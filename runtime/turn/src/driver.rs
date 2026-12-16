// Command adapter for hosts with native validators, provider-executed calls
// and partial dispatch. Flow owns the shared rules for both host protocols.
use crate::engine::{self, *};
use crate::signals::SIGNALS;
use crate::{Command, Draft, Outcome, Reason, Restriction, Verdict};

pub struct State {
    flow: Flow<u32>,
    route: crate::tiers::Route,
    steps: u64,
    limit: u64,
    composing: bool,
    cursor: usize,
    parallel: bool,
    single_violation: bool,
    missing: bool,
    verdicts: Vec<Verdict>,
    keys: Vec<u32>,
    reason: Reason,
    outcome: Outcome,
    promotions: u32,
    pending: bool,
    legacy: Option<u32>,
    dispatched: Vec<u32>,
}

impl State {
    pub fn new() -> Self {
        Self {
            flow: Flow::new(0, 0),
            route: Default::default(),
            steps: 0,
            limit: 0,
            composing: false,
            cursor: 0,
            parallel: false,
            single_violation: false,
            missing: false,
            verdicts: vec![],
            keys: vec![],
            reason: Reason::None,
            outcome: Outcome::Accept,
            promotions: 0,
            pending: false,
            legacy: None,
            dispatched: vec![],
        }
    }
    pub fn route_begin(
        &mut self,
        classified: bool,
        routine: bool,
        advanced: bool,
        confidence: f64,
        threshold: f64,
        reasoning: bool,
    ) -> u32 {
        self.route.begin(
            classified, routine, advanced, confidence, threshold, reasoning,
        ) as u32
    }
    pub fn route_offer(&mut self, tier: usize, input: f64, output: f64, cached: f64, success: f64) {
        self.route.offer(tier, input, output, cached, success)
    }
    pub fn route_next(&mut self) -> u32 {
        self.route.next().map_or(u32::MAX, |index| index as u32)
    }
    pub fn next(&mut self, aborted: bool) -> Command {
        if aborted {
            Command::Aborted
        } else if self.steps < self.limit {
            self.steps += 1;
            Command::Infer
        } else {
            Command::Exhausted
        }
    }
    fn dispatch(&mut self) -> Command {
        if self.parallel {
            Command::Parallel
        } else if self.cursor == self.verdicts.len() {
            self.next(false)
        } else if self.verdicts[self.cursor] == Verdict::Execute {
            Command::Execute
        } else {
            Command::Record
        }
    }
    fn stopped(&self) -> bool {
        matches!(self.outcome, Outcome::Unavailable | Outcome::Exhausted)
    }
    pub fn can_generate(&mut self, left: f64, has_tool: bool, text: bool) -> bool {
        if self.stopped() {
            return false;
        }
        if left > 0.
            && (has_tool
                || (self.flow.scope.selection().replies
                    && (text || self.outcome == Outcome::Accept)))
        {
            return true;
        }
        self.outcome = Outcome::Exhausted;
        false
    }
}

impl State {
    pub fn start(&mut self, limit: f64) {
        self.limit = limit as u64;
    }
    pub fn budget(&mut self, limit: f64, retries: f64) {
        self.flow = Flow::new(limit as u64, retries as u64);
    }
    pub fn compose(&mut self) {
        self.composing = true;
        self.flow.scope = Access::Answer;
    }
    pub fn composing(&mut self) -> bool {
        self.composing
    }
    pub fn proposal(&mut self, limit: f64, clarification: bool) {
        if self.steps > limit as u64 && !self.stopped() && !clarification {
            self.outcome = Outcome::Exhausted;
        }
    }
    pub fn raw_attempt(&mut self, success: bool) -> u32 {
        if self.steps > 1 && !success {
            self.promotions += 1;
        }
        self.promotions
    }
    pub fn answer_scope(&mut self, accepted: bool, evidence: bool) {
        if !accepted && evidence && self.flow.scope == Access::All {
            self.flow.scope = Access::Answer;
        }
    }
    pub fn step(&mut self) -> f64 {
        (self.steps - 1) as f64
    }
    pub fn sampled(
        &mut self,
        unavailable: bool,
        answer: bool,
        aborted: bool,
        stale: bool,
        remote_terminal: bool,
    ) -> Command {
        if unavailable {
            if aborted {
                Command::Aborted
            } else {
                Command::Unavailable
            }
        } else if stale {
            self.next(aborted)
        } else if answer {
            Command::RecordAnswer
        } else if remote_terminal {
            Command::RemoteTerminal
        } else {
            Command::Validate
        }
    }
    pub fn recorded_answer(&mut self, aborted: bool, review: bool) -> Command {
        if aborted {
            Command::Aborted
        } else if review {
            Command::ReviewAnswer
        } else {
            Command::Answer
        }
    }
    pub fn reviewed_answer(&mut self, accepted: bool, aborted: bool, stale: bool) -> Command {
        if aborted {
            Command::Aborted
        } else if stale {
            Command::DiscardAnswer
        } else if !accepted {
            Command::RejectAnswer
        } else {
            Command::Answer
        }
    }
    pub fn begin(&mut self, count: usize, local: usize, limit: f64, reads: bool, each: bool) {
        self.parallel = count > 1 && batch(!(count as f64 <= limit), reads) == Batch::Parallel;
        self.single_violation = !self.parallel && !each && local != 1;
        self.cursor = 0;
        self.missing = false;
        self.reason = Reason::None;
        self.verdicts = vec![Verdict::Execute; count];
        self.keys = vec![0; count];
    }
    pub fn check(
        &mut self,
        i: usize,
        ambiguous: bool,
        remote: bool,
        invalid: bool,
        offered: bool,
    ) -> bool {
        self.missing |= !remote && !offered;
        self.verdicts[i] = if ambiguous {
            Verdict::Invalid
        } else if remote {
            Verdict::Provider
        } else if invalid || self.single_violation {
            Verdict::Invalid
        } else if !offered {
            Verdict::NotOffered
        } else {
            Verdict::Execute
        };
        self.verdicts[i] == Verdict::Execute
    }
    pub fn parallel(&mut self) -> bool {
        self.parallel
    }
    pub fn restrict(
        &mut self,
        answer: bool,
        count: usize,
        limit: f64,
        offered: bool,
    ) -> Restriction {
        if answer {
            Restriction::Empty
        } else if count == 0 {
            Restriction::Allow
        } else if count as f64 > limit {
            Restriction::Multiple
        } else if offered && count as f64 <= limit {
            Restriction::Allow
        } else {
            Restriction::Unavailable
        }
    }
    pub fn checked(&mut self, i: usize, valid: bool, key: u32) {
        self.keys[i] = key;
        self.verdicts[i] = if valid {
            Verdict::Execute
        } else {
            Verdict::Invalid
        };
    }
    pub fn validated(&mut self, aborted: bool, stale: bool, review: bool) -> Command {
        let group = self.parallel && self.verdicts.iter().all(|v| *v == Verdict::Execute);
        let rejected = self
            .flow
            .rejection(&self.keys, |i| self.verdicts[i] = Verdict::Invalid);
        if aborted {
            return Command::SkipBatch;
        }
        if stale {
            return self.next(false);
        }
        self.reason = if self.single_violation && self.verdicts.len() > 1 {
            Reason::Multiple
        } else if self.missing {
            Reason::Unavailable
        } else if group && rejected == Some("duplicate_call") {
            Reason::Multiple
        } else if self.verdicts.contains(&Verdict::Invalid) {
            Reason::Invalid
        } else {
            Reason::None
        };
        if self.parallel
            && (rejected.is_some() || self.verdicts.iter().any(|v| *v != Verdict::Execute))
        {
            Command::SkipBatch
        } else if review && self.verdicts.contains(&Verdict::Execute) {
            if self.parallel {
                Command::ReviewOne
            } else {
                Command::Review
            }
        } else {
            self.dispatch()
        }
    }
    pub fn reason(&mut self) -> Reason {
        self.reason
    }
    pub fn reviewed(&mut self, accepted: bool, aborted: bool, stale: bool) -> Command {
        if aborted {
            Command::SkipBatch
        } else if stale {
            self.next(false)
        } else {
            match engine::reviewed(
                accepted,
                self.cursor,
                if self.parallel {
                    self.verdicts.len()
                } else {
                    1
                },
            ) {
                Reviewed::Repair => Command::RejectBatch,
                Reviewed::Review(next) => {
                    self.cursor = next;
                    Command::ReviewOne
                }
                Reviewed::Dispatch => {
                    self.cursor = 0;
                    self.dispatch()
                }
            }
        }
    }
    pub fn cursor(&mut self) -> u32 {
        self.cursor as u32
    }
    pub fn verdict(&mut self, i: usize) -> Verdict {
        self.verdicts[i]
    }
    pub fn executed(&mut self, terminal: bool, aborted: bool) -> Command {
        self.cursor += 1;
        if aborted {
            Command::Aborted
        } else if terminal {
            Command::Finalize
        } else {
            self.dispatch()
        }
    }
    pub fn finished(&mut self, aborted: bool) -> Command {
        if aborted {
            Command::Aborted
        } else {
            Command::Done
        }
    }
    pub fn remaining(&mut self) -> f64 {
        self.flow.remaining as f64
    }
    pub fn admit(&mut self, retry: bool, allowed: bool) -> bool {
        allowed && self.flow.admit(retry)
    }
    pub fn recover(&mut self, safe: bool, reason: usize, present: bool, ms: f64) -> f64 {
        let name = SIGNALS.get(reason).map_or("", |row| row.0);
        match self.flow.recovery(safe, name, present.then_some(ms)) {
            Recovery::Stop => -2.,
            Recovery::Shrink => -1.,
            Recovery::Delay(ms) => ms as f64,
        }
    }
    pub fn offers_all(&mut self) -> bool {
        self.flow.scope.selection().all
    }
    pub fn offers_reads(&mut self) -> bool {
        self.flow.scope.selection().reads
    }
    pub fn offers_named(&mut self) -> bool {
        self.flow.scope.selection().named
    }
    pub fn offers_replies(&mut self) -> bool {
        self.flow.scope.selection().replies
    }
    pub fn select(&mut self) -> bool {
        if self.flow.scope != Access::All {
            return false;
        }
        self.flow.scope = Access::Required;
        true
    }
    // An SDK handler with unknown effects cannot be retried. A correction
    // can replace the proposal before the last steering check at dispatch.
    pub fn propose_legacy(&mut self, key: u32) -> bool {
        self.legacy = (key != 0).then_some(key);
        if self.dispatched.contains(&key) {
            self.seal();
            return false;
        }
        true
    }
    pub fn dispatched(&mut self) {
        if let Some(key) = self.legacy.take() {
            self.dispatched.push(key);
        }
    }
    pub fn seal(&mut self) -> bool {
        if self.flow.scope == Access::Answer {
            return false;
        }
        self.flow.scope = Access::Answer;
        true
    }
    pub fn redirect(&mut self) {
        if !self.stopped() {
            self.flow.redirect();
            self.legacy = None;
            self.pending = false;
            self.outcome = Outcome::Accept;
        }
    }
    pub fn generation(&mut self) -> u32 {
        if self.pending {
            self.promotions += 1;
        }
        self.pending = true;
        self.promotions
    }
    pub fn outcome(&mut self) -> Outcome {
        self.outcome
    }
    pub fn record(&mut self, code: u32, key: u32, call: bool, read: bool, restored: bool) -> bool {
        use Outcome::*;
        self.pending = false;
        let outcome = [
            Accept,
            Retry,
            Arguments,
            Lookup,
            Clarify,
            Blocked,
            Unavailable,
            Exhausted,
        ][code as usize];
        self.outcome = outcome;
        let event = match outcome {
            Accept => Event::Accept,
            Retry => {
                self.promotions += 1;
                Event::Retry(
                    call.then_some(if read { Kind::Read } else { Kind::Action }),
                    restored || !self.flow.completed.is_empty(),
                )
            }
            Arguments => {
                if key != 0 {
                    self.flow.rejected.push(key);
                }
                Event::Arguments
            }
            Lookup => Event::Lookup,
            Clarify => Event::Clarify,
            Blocked => Event::Blocked,
            Unavailable | Exhausted => return false,
        };
        if !self.flow.transition(event) {
            self.outcome = Exhausted;
        }
        self.outcome == Accept
    }
    pub fn repeated(&mut self, key: u32) -> bool {
        self.flow.rejected.contains(&key)
    }
    pub fn evidence(&mut self) -> bool {
        !self.flow.completed.is_empty()
    }
    pub fn observed(&mut self, key: u32) {
        self.flow.observe([key]);
    }
    pub fn draft(&mut self, left: f64, aborted: bool) -> Draft {
        if !aborted && self.can_generate(left, true, false) {
            Draft::Generate
        } else {
            Draft::Stop
        }
    }
    pub fn drafted(
        &mut self,
        aborted: bool,
        unavailable: bool,
        count: usize,
        valid: bool,
    ) -> Draft {
        if aborted || unavailable {
            Draft::Stop
        } else if count == 1 && valid {
            Draft::Parse
        } else {
            Draft::Generate
        }
    }
    pub fn parsed(&mut self, aborted: bool, valid: bool) -> Draft {
        if aborted {
            Draft::Stop
        } else if valid {
            Draft::Review
        } else {
            Draft::Generate
        }
    }
    pub fn assessed(&mut self, aborted: bool, accepted: bool) -> Draft {
        if aborted {
            Draft::Stop
        } else if accepted {
            Draft::Accept
        } else {
            Draft::Generate
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generation_failure_is_not_overwritten_by_exhaustion() {
        let mut turn = State::new();
        turn.record(Outcome::Unavailable as u32, 0, false, false, false);
        assert!(!turn.can_generate(0., true, false));
        assert_eq!(turn.outcome(), Outcome::Unavailable);
    }

    #[test]
    fn restricted_proposal_requires_an_offered_local_call() {
        let mut turn = State::new();
        assert_eq!(turn.restrict(false, 2, 1., true), Restriction::Multiple);
        assert_eq!(turn.restrict(false, 1, 1., false), Restriction::Unavailable);
        assert_eq!(turn.restrict(false, 1, 1., true), Restriction::Allow);
        assert_eq!(turn.restrict(true, 0, 1., true), Restriction::Empty);
    }

    #[test]
    fn partial_dispatch_reviews_only_executable_calls_as_one_group() {
        let mut turn = State::new();
        turn.start(1.);
        assert_eq!(turn.next(false), Command::Infer);
        turn.begin(3, 2, 1., false, true);
        assert!(!turn.check(0, false, true, false, false));
        assert!(turn.check(1, false, false, false, true));
        assert!(!turn.check(2, false, false, false, false));
        assert_eq!(turn.validated(false, false, true), Command::Review);
        assert_eq!(turn.reviewed(true, false, false), Command::Record);
        assert_eq!(turn.executed(false, false), Command::Execute);
        assert_eq!(turn.cursor(), 1);
        assert_eq!(turn.executed(false, false), Command::Record);
        assert_eq!(turn.executed(false, false), Command::Exhausted);
    }

    #[test]
    fn steering_discards_only_undispatched_sdk_proposals() {
        let mut turn = State::new();
        assert!(turn.propose_legacy(7));
        turn.redirect();
        turn.dispatched();
        assert!(turn.propose_legacy(7));
        turn.dispatched();
        turn.redirect();
        assert!(!turn.propose_legacy(7));
        assert_eq!(turn.flow.scope, Access::Answer);
    }

    #[test]
    fn retry_spends_both_generation_and_recovery_capacity() {
        let mut turn = State::new();
        turn.budget(3., 1.);
        assert!(turn.admit(false, true));
        assert!(turn.admit(true, true));
        assert!(!turn.admit(true, true));
        assert_eq!(turn.remaining(), 1.);
        assert!(turn.admit(false, true));
        assert!(!turn.admit(false, true));
    }
}
