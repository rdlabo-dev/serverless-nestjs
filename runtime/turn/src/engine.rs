#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Read,
    Proposal,
    Action,
}

// Native replay compares complete JSON values. The npm host interns their
// canonical encodings within one instance, preserving array order.
pub fn preview_matches<T: PartialEq>(saved: T, current: T) -> bool {
    saved == current
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Access {
    All,
    Reads,
    Lookup,
    Required,
    Answer,
    Stop,
}

#[derive(Clone, Copy)]
pub enum Event {
    Accept,
    Observed,
    Redirect,
    Arguments,
    Lookup,
    Clarify,
    Blocked,
    Retry(Option<Kind>, bool),
}

// Keep names and concrete tool objects in the host. Both transports use
// these same permissions to select from the host's authorized candidates.
#[derive(Clone, Copy)]
pub struct Selection {
    pub all: bool,
    pub reads: bool,
    pub named: bool,
    pub replies: bool,
}

impl Access {
    pub fn next(self, event: Event) -> Self {
        use Access::*;
        use Event::Retry;
        match (self, event) {
            (Stop, _) | (Answer, Event::Lookup) => Stop,
            (_, Event::Redirect) => All,
            (Answer, _) | (_, Event::Clarify | Event::Blocked) => Answer,
            (_, Event::Lookup) => Lookup,
            (_, Event::Arguments) => Required,
            (Required | Lookup, Event::Observed) | (Lookup, Event::Accept) => Reads,
            (Required | Lookup | Reads, Retry(Some(_), _)) | (_, Retry(Some(Kind::Read), true)) => {
                Lookup
            }
            (Required | Lookup, Retry(None, _)) | (_, Retry(None, true)) => Reads,
            _ => self,
        }
    }

    pub fn selection(self) -> Selection {
        use Access::*;
        Selection {
            all: self == All,
            reads: matches!(self, All | Reads | Lookup),
            named: self == Required,
            replies: matches!(self, All | Reads | Answer),
        }
    }
}

#[derive(PartialEq)]
pub enum Batch {
    MultipleCalls,
    InvalidBatch,
    Parallel,
}

pub fn batch(over_limit: bool, reads_only: bool) -> Batch {
    match (over_limit, reads_only) {
        (true, _) => Batch::MultipleCalls,
        (_, false) => Batch::InvalidBatch,
        _ => Batch::Parallel,
    }
}

impl<T: PartialEq> Flow<T> {
    // The host supplies post-validation identities, independent of provider IDs.
    pub fn rejection(
        &self,
        calls: &[T],
        mut on_completed: impl FnMut(usize),
    ) -> Option<&'static str> {
        let duplicate = calls
            .iter()
            .enumerate()
            .any(|(i, call)| calls[..i].contains(call));
        let mut completed = false;
        for (i, call) in calls.iter().enumerate() {
            if self.completed.contains(call) {
                on_completed(i);
                completed = true;
            }
        }
        if duplicate {
            Some("duplicate_call")
        } else if completed {
            Some("completed_read")
        } else {
            None
        }
    }
}

// Native bindings retain typed calls. The JS adapter interns signatures so
// schema transforms, opaque objects and closures never cross the Wasm ABI.
pub struct Flow<T> {
    pub remaining: u64,
    retries: u64,
    pub scope: Access,
    pub completed: Vec<T>,
    pub rejected: Vec<T>,
    revising_answer: bool,
}

pub enum Recovery {
    Stop,
    Shrink,
    Delay(u64),
}

impl<T> Flow<T> {
    pub fn new(remaining: u64, retries: u64) -> Self {
        Self {
            remaining,
            retries,
            scope: Access::All,
            completed: vec![],
            rejected: vec![],
            revising_answer: false,
        }
    }
    // A second request may have spent the retry while the host was waiting.
    pub fn admit(&mut self, retry: bool) -> bool {
        if self.remaining == 0 || (retry && self.retries == 0) {
            return false;
        }
        self.remaining -= 1;
        if retry {
            self.retries -= 1;
        }
        true
    }
    pub fn transition(&mut self, event: Event) -> bool {
        self.revising_answer = matches!(event, Event::Retry(None, true));
        self.scope = self.scope.next(event);
        self.scope != Access::Stop
    }
    // A rejected draft may need another fact. If its repair only repeats
    // one completed read, spend the next generation on the reply. Never
    // satisfy an explicit lookup request or discard a mixed batch this way.
    pub fn recover_read(&mut self, reason: Option<&str>, count: usize) {
        if self.revising_answer
            && self.scope == Access::Reads
            && reason == Some("completed_read")
            && count == 1
        {
            self.scope = Access::Answer;
        }
    }
    pub fn redirect(&mut self) {
        self.transition(Event::Redirect);
        self.completed.clear();
        self.rejected.clear();
    }
    pub fn observe(&mut self, calls: impl IntoIterator<Item = T>) {
        self.transition(Event::Observed);
        self.completed.extend(calls);
        self.rejected.clear();
    }
    pub fn recovery(&self, safe: bool, reason: &str, delay: Option<f64>) -> Recovery {
        if !safe || self.remaining == 0 || self.retries == 0 {
            return Recovery::Stop;
        }
        match (reason, delay) {
            ("context_length_exceeded", _) => Recovery::Shrink,
            ("transient", None) => Recovery::Delay(100),
            ("rate_limit" | "transient", Some(ms))
                if (0.0..=1000.0).contains(&ms) && ms.fract() == 0.0 =>
            {
                Recovery::Delay(ms as u64)
            }
            _ => Recovery::Stop,
        }
    }
}

pub enum Reviewed {
    Review(usize),
    Dispatch,
    Repair,
}

pub fn reviewed(accepted: bool, index: usize, count: usize) -> Reviewed {
    if !accepted {
        Reviewed::Repair
    } else if index + 1 < count {
        Reviewed::Review(index + 1)
    } else {
        Reviewed::Dispatch
    }
}

// The host measures its own wire representation. Only sizes and JSON types
// cross the npm boundary, keeping projected values and key order local.
pub fn compact_output(bytes: usize) -> bool {
    bytes >= 192
}

pub fn retain_field(boolean: bool, number: bool, text: bool, utf16: usize) -> bool {
    boolean || number || (text && utf16 <= 64)
}

pub fn keep_summary(original: usize, summary: usize, fields: usize) -> bool {
    fields > 0 && summary.saturating_mul(2) < original
}
