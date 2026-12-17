// Command adapter for hosts with native validators, provider-executed calls
// and partial dispatch. Flow owns the shared rules for both host protocols.
use crate::engine::{self, *};
use crate::limits::{self, count};
use crate::signals::SIGNALS;
use crate::{Command, Draft, Outcome, Reason, Reservation, Restriction, Verdict};

pub struct State {
    replaced: Vec<u32>,
    reads: crate::reads::Reads,
    grant: crate::grant::Grant<u32>,
    active: Vec<u32>,
    requested: Vec<u32>,
    required: Vec<u32>,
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
}

impl State {
    pub fn read_begin(&mut self, count: usize) {
        self.reads = crate::reads::Reads::new(count);
    }
    pub fn read_input(&mut self, index: usize, field: usize) {
        self.reads.input(index, field);
    }
    pub fn read_output(&mut self, index: usize, field: usize, seen: bool) {
        self.reads.output(index, field, seen);
    }
    pub fn read_parent(&self, index: usize) -> u32 {
        self.reads
            .source(index)
            .map_or(0, |(slot, _)| slot as u32 + 1)
    }
    pub fn read_rank(&self, index: usize) -> u32 {
        self.reads.rank(index)
    }
    pub fn read_finish(&mut self) {
        self.reads.finish();
    }
    pub fn read_omit(&self, index: usize) -> bool {
        self.reads.omit(index)
    }
    pub fn complete_tokens(&self, known: f64, missing: bool) -> f64 {
        count(known)
            .and_then(|n| limits::complete(n, missing))
            .map_or(f64::NAN, |n| n as f64)
    }
    pub fn token_sum(&self, total: f64, next: f64) -> f64 {
        limits::sum(count(total), count(next)).map_or(f64::NAN, |n| n as f64)
    }
    pub fn token_grant(
        &self,
        limit: f64,
        used: f64,
        requested: f64,
        partial: bool,
        unknown: bool,
    ) -> f64 {
        let (Some(limit), Some(used), Some(requested)) =
            (count(limit), count(used), count(requested))
        else {
            return 0.0;
        };
        limits::grant(limit, used, requested, partial, unknown) as f64
    }
    pub fn token_stop(&self, known: f64, limit: f64, reserved: bool) -> bool {
        limits::exhausted(count(known), count(limit), reserved)
    }
    // Numeric-only quota stores cannot persist incomplete usage.
    pub fn settle_tokens(&self, known: f64, reserved: f64, unknown: bool) -> f64 {
        if unknown { known.max(reserved) } else { known }
    }
    pub fn reservation_status(
        &self,
        used: f64,
        held: f64,
        requested: f64,
        limit: f64,
        background: bool,
    ) -> Reservation {
        if used >= limit {
            Reservation::Limit
        } else if used + held + (if background { requested } else { 0.0 }) >= limit {
            Reservation::Busy
        } else {
            Reservation::Granted
        }
    }
    pub fn current_permission(&mut self, id: u32) {
        self.grant.current.push(id);
    }
    pub fn granted_scope(&mut self, id: u32) {
        self.grant.scopes.push(id);
    }
    pub fn active_scope(&mut self, id: u32) {
        self.active.push(id);
    }
    pub fn requested_scope(&mut self, id: u32) {
        self.requested.push(id);
    }
    pub fn required_scope(&mut self, id: u32) {
        self.required.push(id);
    }
    pub fn permits(&self, id: u32) -> bool {
        self.grant.allows(&id)
    }
    pub fn in_scope(&self, id: u32) -> bool {
        self.grant.scopes.contains(&id)
    }
    pub fn allows_requested(&self) -> bool {
        self.grant.allows_all(&self.requested)
    }
    pub fn can_issue(&self, issue: u32) -> bool {
        self.grant.can_issue(&self.requested, &issue)
    }
    pub fn can_delegate(&self, issue: u32, now: f64, expires: f64, parent: f64) -> bool {
        self.grant.can_delegate(
            &self.active,
            &self.requested,
            &self.required,
            issue,
            now as u64,
            expires as u64,
            parent as u64,
        )
    }
    pub fn approval_unavailable(&self, action: bool, can_approve: bool) -> bool {
        crate::grant::approval_unavailable(action, can_approve)
    }
    pub fn catalog_access(
        &self,
        visible: bool,
        unavailable: bool,
        restricted: bool,
        declared: bool,
        missing: bool,
    ) -> bool {
        crate::grant::catalog_access(visible, unavailable, restricted, declared, missing)
    }

    pub fn new() -> Self {
        Self {
            replaced: vec![],
            reads: Default::default(),
            grant: crate::grant::Grant {
                scopes: vec![],
                current: vec![],
            },
            active: vec![],
            requested: vec![],
            required: vec![],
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
    pub fn validated(
        &mut self,
        aborted: bool,
        stale: bool,
        review: bool,
        undeclared_operation: bool,
    ) -> Command {
        if aborted {
            return Command::SkipBatch;
        }
        if stale {
            return self.next(false);
        }
        // Dropping an unknown field can silently change the target of a write.
        // Allow clarification, but no further operations until new user input.
        if undeclared_operation {
            self.reason = Reason::Invalid;
            self.record(Outcome::Clarify as u32, 0, false, false, false);
            return Command::SkipBatch;
        }
        let group = self.parallel && self.verdicts.iter().all(|v| *v == Verdict::Execute);
        let rejected = self
            .flow
            .check_calls(&self.keys, |i| self.verdicts[i] = Verdict::Invalid);
        self.reason = if self.single_violation && self.verdicts.len() > 1 {
            Reason::Multiple
        } else if self.missing {
            Reason::Unavailable
        } else if group && rejected == Some(Rejection::DuplicateCall) {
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
    pub fn preview_matches(&mut self, saved: u32, current: u32) -> bool {
        engine::preview_matches(saved, current)
    }
    pub fn redirect(&mut self) {
        if !self.stopped() {
            self.flow.redirect();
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
        self.outcome = if outcome == Retry && self.flow.repeated_retry((key != 0).then_some(key)) {
            Clarify
        } else {
            outcome
        };
        let event = match self.outcome {
            Accept => Event::Accept,
            Retry => {
                self.promotions += 1;
                // Regenerating a malformed question must not relax its review rubric.
                if self.flow.retry_question {
                    self.outcome = Clarify;
                }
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
    pub fn retry_question(&self) -> bool {
        self.flow.retry_question
    }
    pub fn repeated(&mut self, key: u32) -> bool {
        self.flow.rejected.contains(&key)
    }
    pub fn visible_page(&mut self, key: u32, restarted: bool, cursor: bool) -> bool {
        engine::visible_page(&mut self.replaced, key, restarted, cursor)
    }
    pub fn output_bytes(&self) -> f64 {
        engine::OUTPUT_BYTES as f64
    }
    pub fn output_remaining(&self, remaining: f64, bytes: f64) -> f64 {
        engine::output_remaining(remaining as u64, bytes as u64).map_or(-1.0, |n| n as f64)
    }
    pub fn compact_output(&self, bytes: usize) -> bool {
        engine::compact_output(bytes)
    }
    pub fn retain_field(&self, boolean: bool, number: bool, text: bool, utf16: usize) -> bool {
        engine::retain_field(boolean, number, text, utf16)
    }
    pub fn keep_summary(&self, original: usize, summary: usize, fields: usize) -> bool {
        engine::keep_summary(original, summary, fields)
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
    fn undeclared_operation_requires_new_input_before_another_write() {
        let mut turn = State::new();
        turn.begin(1, 1, 1., false, false);
        turn.checked(0, false, 0);
        assert_eq!(
            turn.validated(false, false, false, true),
            Command::SkipBatch
        );
        assert_eq!(turn.reason(), Reason::Invalid);
        assert_eq!(turn.outcome(), Outcome::Clarify);
        assert!(turn.offers_replies());
        assert!(!turn.offers_all() && !turn.offers_named() && !turn.offers_reads());
        turn.redirect();
        assert!(turn.offers_all());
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
        assert_eq!(turn.validated(false, false, true, false), Command::Review);
        assert_eq!(turn.reviewed(true, false, false), Command::Record);
        assert_eq!(turn.executed(false, false), Command::Execute);
        assert_eq!(turn.cursor(), 1);
        assert_eq!(turn.executed(false, false), Command::Record);
        assert_eq!(turn.executed(false, false), Command::Exhausted);
    }

    #[test]
    fn steering_clears_prior_evidence_and_pending_generation() {
        let mut turn = State::new();
        turn.observed(7);
        assert!(turn.evidence());
        assert_eq!(turn.generation(), 0);
        turn.redirect();
        assert!(!turn.evidence());
        assert_eq!(turn.generation(), 0);
        assert!(turn.offers_all());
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
