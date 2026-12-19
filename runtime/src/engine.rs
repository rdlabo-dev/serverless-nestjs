#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Read,
    Proposal,
    Action,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Access {
    All,
    Reads,
    Draft,
    Lookup,
    Required,
    Answer,
    Stop,
}

#[derive(Clone, Copy)]
pub enum Event {
    Accept,
    Observed,
    RepeatedRead,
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
            (Draft, Retry(None, _)) | (Reads, Event::RepeatedRead) => Draft,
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
            replies: matches!(self, All | Reads | Draft | Answer),
        }
    }
}

#[derive(PartialEq)]
pub enum Batch {
    MultipleCalls,
    InvalidBatch,
    Parallel,
}

pub fn batch(count: u64, limit: u64, reads_only: impl FnOnce() -> bool) -> Batch {
    if count > limit {
        Batch::MultipleCalls
    } else if reads_only() {
        Batch::Parallel
    } else {
        Batch::InvalidBatch
    }
}

#[derive(PartialEq)]
pub enum Rejection {
    DuplicateCall,
    CompletedRead,
}

impl<T: PartialEq> Flow<T> {
    // A second rejection of the same read supplies no new evidence.
    pub fn repeated_lookup(&mut self, read: Option<T>) -> bool {
        let repeated = read.is_some() && self.declined_lookup == read;
        self.declined_lookup = read;
        repeated
    }

    // Allow a fresh review after promotion. A second retry of the same
    // operation without new evidence can only lead to clarification.
    pub fn repeated_retry(&mut self, operation: Option<T>) -> bool {
        if let Some(prior) = self.retrying.take()
            && operation.as_ref() == Some(&prior)
        {
            self.rejected.push(prior);
            return true;
        }
        self.retrying = operation;
        false
    }

    // The host supplies post-validation identities, independent of provider IDs.
    pub fn check_calls(
        &mut self,
        calls: &[T],
        mut on_completed: impl FnMut(usize),
    ) -> Option<Rejection> {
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
            Some(Rejection::DuplicateCall)
        } else if completed {
            // In a read-only phase a single repeat adds no evidence.
            // Mixed batches can still contain a missing fact.
            if calls.len() == 1 {
                self.transition(Event::RepeatedRead);
            }
            Some(Rejection::CompletedRead)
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
    retrying: Option<T>,
    declined_lookup: Option<T>,
    pub retry_question: bool,
    pub unexecuted_read: bool,
    pub unexecuted_operation: bool,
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
            retrying: None,
            declined_lookup: None,
            retry_question: false,
            unexecuted_read: false,
            unexecuted_operation: false,
        }
    }
    // Check at generation time: a malformed or completed call may have
    // consumed a step without producing a new reviewer verdict.
    pub fn reserve_reply(&mut self) -> bool {
        if self.scope == Access::Lookup && self.remaining == 1 {
            self.transition(Event::Blocked);
            return true;
        }
        false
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
        self.unexecuted_read = matches!(event, Event::Retry(Some(Kind::Read), _))
            || (matches!(event, Event::Lookup) && self.declined_lookup.is_some());
        if !matches!(event, Event::Lookup) {
            self.declined_lookup = None;
        }
        if !matches!(event, Event::Retry(..)) {
            self.retrying = None;
            self.retry_question = matches!(event, Event::Clarify);
        }
        self.scope = self.scope.next(event);
        self.scope != Access::Stop
    }
    pub fn redirect(&mut self) {
        self.unexecuted_operation = false;
        self.transition(Event::Redirect);
        self.completed.clear();
        self.rejected.clear();
    }
    pub fn observe(&mut self, calls: impl IntoIterator<Item = T>) {
        // A review verdict is not evidence. Resume answering a corrected
        // read-only request only after the host has returned a result.
        self.unexecuted_operation = false;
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
pub const OUTPUT_BYTES: u64 = 16384;

// Both projections visit the newest evidence first. A restart invalidates
// older pages of this query, never an unrelated result or the journal.
pub fn visible_page<T: PartialEq>(
    replaced: &mut Vec<T>,
    key: T,
    restarted: bool,
    cursor: bool,
) -> bool {
    if replaced.contains(&key) {
        return false;
    }
    if restarted && cursor {
        replaced.push(key);
    }
    true
}

pub fn output_remaining(remaining: u64, bytes: u64) -> Option<u64> {
    remaining.checked_sub(bytes)
}

pub fn compact_output(bytes: usize) -> bool {
    bytes >= 192
}

pub fn retain_field(boolean: bool, number: bool, text: bool, utf16: usize) -> bool {
    boolean || number || (text && utf16 <= 64)
}

pub fn keep_summary(original: usize, summary: usize, fields: usize) -> bool {
    fields > 0 && summary.saturating_mul(2) < original
}
