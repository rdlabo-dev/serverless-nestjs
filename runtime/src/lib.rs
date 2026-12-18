// Private replay slice. The host supplies typed tool definitions and owns all I/O.
// The host must authorize a write after review and before calling its handler.
pub mod access;
mod billing;
mod bindings;
mod budget;
mod dialogue;
mod engine;
mod events;
mod evidence;
mod failure;
mod grant;
mod journal;
mod limits;
#[cfg(all(not(target_arch = "wasm32"), not(feature = "python")))]
mod native;
#[cfg(any(target_arch = "wasm32", feature = "python", test))]
mod page;
mod policy;
mod prompts;
#[cfg(all(not(target_arch = "wasm32"), feature = "python"))]
mod read_summaries;
mod routing;
mod schema;
mod signals;
mod snapshot;
mod tiers;
mod tool;
mod usage;
use engine::{Access, Batch, Event, Flow, Recovery, Rejection, Reviewed};
use policy::{Resolution, Write};
use tool::{Call, Kind, Tool};

use prompts::PROMPTS;
#[cfg(all(not(target_arch = "wasm32"), feature = "python"))]
use pyo3::prelude::*;
use serde::Deserialize;
use serde_json::{Value, json};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Reply {
    Answer,
    Question,
    Limitation,
}

impl Reply {
    fn tool(self) -> &'static str {
        match self {
            Self::Question => "ask_user",
            Self::Limitation => "explain_blocker",
            Self::Answer => "answer_question",
        }
    }

    fn kind(self) -> &'static str {
        match self {
            Self::Question => "question",
            Self::Limitation => "limitation",
            Self::Answer => "answer",
        }
    }
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Proposal {
    Calls { calls: Vec<Call> },
    Answer { text: String, reply: Option<Reply> },
}

// Usage comes from the host, outside the model-authored proposal.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Receipt {
    value: Value,
    tokens: Option<u64>,
    max_tokens: Option<u64>,
    grant: Option<Value>,
    max_parallel_reads: Option<usize>,
    terminal_instructions: Option<String>,
    #[serde(default)]
    charge: Value,
    #[serde(default)]
    failure: Value,
    rejection: Option<String>,
    steer: Option<String>,
    result_bytes: Option<Vec<usize>>,
    journal: Option<Journal>,
    operation: Option<String>,
    dialogue: Option<dialogue::Dialogue>,
}

// Supplied only at start. The host binds the journal to one authorized
// operation ID. An absent or malformed entry must never imply permission.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    question: String,
    #[serde(rename = "budgetScope")]
    budget_scope: Option<String>,
    saved: Value,
}

enum Phase {
    Start,
    Generate,
    Normalize(Vec<Call>, usize, Kind),
    Preview(Call),
    Review(Vec<Call>, usize, Kind),
    Answer(String, Option<Reply>),
    Read(Vec<Call>),
    Approve(Call),
    Claim(Call),
    Reconcile,
    Write,
    End,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(all(not(target_arch = "wasm32"), feature = "python"), pyclass)]
pub struct Turn {
    catalog: Vec<Tool>,
    phase: Phase,
    events: Option<events::Events>,
    interrupted_stage: Option<&'static str>,
    flow: Flow<Call>,
    max_parallel_reads: usize,
    terminal_instructions: Option<String>,
    usage: usage::Usage,
    journaled: bool,
    operation: Option<journal::Operation>,
    preview: Option<Value>,
    tiers: Vec<&'static str>,
    correction: Option<String>,
    rejected_step: bool,
    required_reply: Option<Reply>,
    snapshots: snapshot::Snapshots,
    dialogue: Option<dialogue::Dialogue>,
}

fn has_text(text: &str) -> bool {
    !text.trim().is_empty()
}

fn action_receipt(text: &Value) -> Value {
    if text.as_str().is_some_and(has_text) {
        json!({"complete":text})
    } else {
        json!({"stop":"thread_conflict"})
    }
}

impl Turn {
    // Host constructors must validate before reserving funds or classifying.
    // Parse before any Wasm u32 coercion or Python bool-to-int conversion.
    #[cfg(any(test, target_arch = "wasm32", feature = "python"))]
    fn configured(limits: &str, definitions: &str) -> Result<Self, &'static str> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Limits {
            max_steps: u32,
            max_tokens: Option<u64>,
            max_parallel_reads: Option<usize>,
        }
        let limits: Limits = serde_json::from_str(limits).map_err(|_| "invalid_limit")?;
        let mut turn = start(limits.max_steps, definitions)?;
        turn.set_limits(limits.max_tokens, limits.max_parallel_reads)
            .map_err(|_| "invalid_limit")?;
        Ok(turn)
    }

    pub fn can_classify(&self) -> bool {
        matches!(self.phase, Phase::Start) && self.flow.remaining > 0 && !self.usage.exhausted()
    }

    fn set_limits(
        &mut self,
        tokens: Option<u64>,
        reads: Option<usize>,
    ) -> Result<(), &'static str> {
        if let Some(limit) = tokens {
            if !matches!(self.phase, Phase::Start) {
                return Err("invalid token limit");
            }
            self.usage.limit(limit)?;
        }
        if let Some(limit) = reads {
            if !matches!(self.phase, Phase::Start) || !(1..=2).contains(&limit) {
                return Err("invalid parallel read limit");
            }
            self.max_parallel_reads = self.max_parallel_reads.min(limit);
        }
        Ok(())
    }

    fn selected(&self) -> Option<&str> {
        self.flow.rejected.last().map(|call| call.name.as_str())
    }

    fn generate(&mut self, evidence: Value) -> Value {
        self.request_generation(evidence, false)
    }

    fn request_generation(&mut self, evidence: Value, retry: bool) -> Value {
        if self.flow.reserve_reply() {
            self.required_reply = Some(Reply::Limitation);
            self.correction = Some("blocked".into());
        }
        if !self.flow.admit(retry) {
            return json!({"stop":"max_steps"});
        }
        self.phase = Phase::Generate;
        let tools: Vec<_> = self
            .flow
            .scope
            .offered(&self.catalog, self.selected())
            .filter(|_| self.required_reply.is_none())
            .map(|tool| &tool.name)
            .collect();
        let (replies, required) = self.flow.scope.replies(self.selected());
        let system = PROMPTS.system(
            self.terminal_instructions.as_deref(),
            !self.catalog.is_empty(),
            replies,
            self.correction.as_deref(),
            self.rejected_step,
            !self.flow.completed.is_empty(),
        );
        let required = self.required_reply.map(Reply::tool).or(required);
        let rejected = match self.flow.scope {
            Access::Required => self.flow.rejected.last().map(|call| &call.args),
            _ => None,
        };
        json!({"generate":{"view":self.snapshots.view(),"system":system, "tier":self.tiers[0], "evidence":evidence, "tools":tools,
            "maxParallelReads":self.max_parallel_reads, "replies":replies, "required":required, "rejectedArguments":rejected}})
    }

    fn promote(&mut self) {
        if self.tiers.len() > 1 {
            self.tiers.remove(0);
        }
    }

    fn repair(
        &mut self,
        verdict: &Value,
        rejected: Option<(&Call, Kind)>,
    ) -> Result<Value, &'static str> {
        let repeated = verdict == "retry"
            && self.flow.repeated_retry(
                rejected
                    .filter(|(_, kind)| *kind != Kind::Read)
                    .map(|(call, _)| call.clone()),
            );
        let verdict = if repeated {
            Some("clarify")
        } else if verdict == "lookup"
            && self.flow.repeated_lookup(
                rejected
                    .filter(|(_, kind)| *kind == Kind::Read)
                    .map(|(call, _)| call.clone()),
            )
        {
            Some("blocked")
        } else {
            verdict.as_str()
        };
        let event = match verdict {
            Some("clarify") => {
                self.required_reply = Some(Reply::Question);
                Event::Clarify
            }
            Some("blocked") => {
                self.required_reply = Some(Reply::Limitation);
                Event::Blocked
            }
            Some("lookup") => {
                if !self.catalog.iter().any(|t| t.kind == Kind::Read) {
                    return Ok(json!({"stop":"max_steps"}));
                }
                self.required_reply = None;
                Event::Lookup
            }
            Some("arguments") => {
                let (call, _) = rejected.ok_or("expected call")?;
                self.flow.rejected.push(call.clone());
                Event::Arguments
            }
            Some("retry") => {
                self.promote();
                Event::Retry(
                    rejected.map(|(_, kind)| kind),
                    !self.flow.completed.is_empty(),
                )
            }
            _ => return Err("unsupported verdict"),
        };
        if !self.flow.transition(event) {
            return Ok(json!({"stop":"max_steps"}));
        }
        self.rejected_step = true;
        self.correction = verdict.map(str::to_owned);
        Ok(self.generate(Value::Null))
    }

    fn review(&mut self, calls: Vec<Call>, index: usize, kind: Kind) -> Value {
        if self.flow.rejected.contains(&calls[index]) {
            return json!({"stop": if self.flow.remaining == 0 {"max_steps"} else {"error"}});
        }
        let rubric = PROMPTS.rubric("operation", kind == Kind::Read);
        let request = json!({"review":calls[index], "rubric":rubric});
        self.phase = Phase::Review(calls, index, kind);
        request
    }

    // A generation that missed a required lookup or repeated a completed
    // read never reached review. Promote the next attempt in either case.
    fn regenerate(&mut self) -> Value {
        self.rejected_step = true;
        self.promote();
        self.generate(Value::Null)
    }

    // A rejected proposal spends a generation, not a transport retry.
    // Preserve the current tool restrictions and any completed reads.
    fn reject(&mut self, reason: &str) -> Value {
        let mut request = if self.flow.remaining == 0 {
            self.phase = Phase::End;
            json!({"stop":"exhausted"})
        } else {
            self.regenerate()
        };
        request["rejection"] = json!(reason);
        request
    }

    fn propose(&mut self, proposal: Proposal) -> Result<Value, &'static str> {
        let calls = match proposal {
            Proposal::Answer { .. } if matches!(self.flow.scope, Access::Lookup) => {
                return Ok(self.regenerate());
            }
            Proposal::Answer { text, .. } if !has_text(&text) => {
                return Ok(self.reject("empty_generation"));
            }
            Proposal::Answer { text, reply } if !matches!(self.flow.scope, Access::Required) => {
                // Forced clarification remains a question on text-only transports.
                let reply = match self.correction.as_deref() {
                    Some("clarify") if self.flow.retry_question => reply.or(self.required_reply),
                    Some("retry") => reply.or(self.required_reply),
                    _ => reply,
                };
                if let (Some(required), Some(kind)) = (self.required_reply, reply) {
                    if required != kind {
                        return Ok(self.reject("unavailable"));
                    }
                }
                let kind = reply.unwrap_or(Reply::Answer).kind();
                let request = json!({"review":{"text":text}, "rubric":PROMPTS.rubric(kind, false),
                    "reviewAsAnswer":kind == "answer" && !self.catalog.is_empty()});
                self.phase = Phase::Answer(text, reply);
                return Ok(request);
            }
            Proposal::Answer { .. } => return Err("expected corrected arguments"),
            Proposal::Calls { .. } if self.required_reply.is_some() => {
                return Err("unavailable tool");
            }
            Proposal::Calls { calls } => calls,
        };
        if calls.iter().any(|call| {
            self.flow
                .scope
                .offered(&self.catalog, self.selected())
                .any(|tool| tool.name == call.name && tool.needs_clarification(&call.args))
        }) {
            self.flow.retry_question = true;
            return self.repair(&json!("clarify"), None);
        }
        if calls.len() > 1 {
            let over = calls.len() > self.max_parallel_reads;
            let reads = !over
                && calls.iter().all(|call| {
                    self.catalog
                        .iter()
                        .any(|tool| tool.name == call.name && tool.kind == Kind::Read)
                });
            match engine::batch(over, reads) {
                Batch::MultipleCalls => return Ok(self.reject("multiple_calls")),
                Batch::InvalidBatch => return Err("invalid batch"),
                Batch::Parallel => {}
            }
        }
        let Some(kind) = self
            .flow
            .scope
            .validate(&self.catalog, self.selected(), &calls)?
        else {
            return Ok(self.reject("invalid_call"));
        };
        self.prepare(calls, 0, kind)
    }

    // The host transforms each proposed input once. Everything downstream,
    // including duplicate detection, operates on the checked execution value.
    fn prepare(
        &mut self,
        calls: Vec<Call>,
        from: usize,
        kind: Kind,
    ) -> Result<Value, &'static str> {
        for (i, call) in calls.iter().enumerate().skip(from) {
            let tool = self.tool(call);
            if kind == Kind::Action && tool.contract_version.is_some() && self.operation.is_none() {
                return Err("missing operation");
            }
            if tool.needs_normalization() {
                let request = json!({"normalize":call,"contractVersion":tool.contract_version});
                self.phase = Phase::Normalize(calls, i, kind);
                return Ok(request);
            }
        }
        if let Some(reason) = self.flow.check_calls(&calls, |_| {}) {
            return Ok(self.reject(match reason {
                Rejection::DuplicateCall => "duplicate_call",
                Rejection::CompletedRead => "completed_read",
            }));
        }
        Ok(self.review(calls, 0, kind))
    }

    #[cfg(test)]
    fn advance(&mut self, input: Value) -> Result<Value, &'static str> {
        self.advance_measured(input, None)
    }

    fn write(&mut self, call: Call) -> Value {
        self.phase = Phase::Write;
        let mut request = json!({"execute":[call]});
        if let Some(preview) = &self.preview {
            request["expectedVersion"] = preview["revision"].clone();
        }
        request
    }

    fn advance_measured(
        &mut self,
        input: Value,
        sizes: Option<&[usize]>,
    ) -> Result<Value, &'static str> {
        // Consume the pending operation before crossing back into the host.
        // A malformed receipt must never reopen a write.
        let phase = std::mem::replace(&mut self.phase, Phase::End);
        Ok(match phase {
            Phase::Start => {
                self.tiers = routing::attempts(input)?;
                self.generate(Value::Null)
            }
            Phase::Generate => {
                // Serde also accepts structs encoded as positional tuples.
                if input["calls"]
                    .as_array()
                    .is_some_and(|calls| calls.iter().any(|c| !c.is_object()))
                {
                    return Err("invalid call");
                }
                self.propose(serde_json::from_value(input).map_err(|_| "invalid proposal")?)?
            }
            Phase::Normalize(mut calls, i, kind) => {
                if !self.tool(&calls[i]).accepts_normalized(&input) {
                    return Ok(self.reject("invalid_call"));
                }
                calls[i].args = input;
                self.prepare(calls, i + 1, kind)?
            }
            Phase::Preview(call) => {
                if !journal::valid_preview(&input) {
                    return Err("invalid preview");
                }
                let changed = self
                    .preview
                    .as_ref()
                    .is_some_and(|saved| !engine::preview_matches(saved, &input));
                self.preview = Some(input);
                if changed {
                    json!({"stop":"confirmation_required","pending":self.record(&call, "pending")})
                } else {
                    self.approval_request(call)
                }
            }
            Phase::Review(calls, index, kind) => {
                match engine::reviewed(input == "accept", index, calls.len()) {
                    Reviewed::Review(next) => self.review(calls, next, kind),
                    Reviewed::Dispatch if kind == Kind::Proposal => {
                        json!({"stop":"proposal","proposal":calls[0]})
                    }
                    Reviewed::Dispatch if kind == Kind::Action => {
                        self.preview_or_approve(calls[0].clone())
                    }
                    Reviewed::Dispatch => {
                        self.flow.transition(Event::Accept);
                        let request = json!({"execute":calls});
                        self.phase = Phase::Read(calls);
                        request
                    }
                    Reviewed::Repair => self.repair(&input, Some((&calls[index], kind)))?,
                }
            }
            Phase::Read(calls)
                if input
                    .as_array()
                    .is_some_and(|values| values.len() == calls.len()) =>
            {
                self.correction = None;
                self.snapshots.append(&calls, &input, sizes)?;
                self.flow.observe(calls);
                self.generate(input)
            }
            Phase::Approve(call) => {
                match policy::approval(
                    self.matches_receipt(&call, &input, "pending"),
                    self.journaled,
                ) {
                    Write::Claim => {
                        let request = json!({"claim":self.record(&call, "claimed")});
                        self.phase = Phase::Claim(call);
                        request
                    }
                    Write::Execute => self.write(call),
                    Write::Confirm if self.operation.is_some() && input == false => {
                        json!({"stop":"confirmation_required","pending":self.record(&call, "pending")})
                    }
                    Write::Confirm => json!({"stop":"confirmation_required"}),
                }
            }
            Phase::Claim(call) if self.matches_receipt(&call, &input, "claimed") => {
                self.write(call)
            }
            Phase::Claim(_) => json!({"stop":"thread_conflict"}),
            Phase::Reconcile => match policy::reconcile(input["status"].as_str()) {
                Resolution::Completed => action_receipt(&input["text"]),
                Resolution::Invalidated => json!({"stop":"not_executed"}),
                Resolution::Conflict => json!({"stop":"thread_conflict"}),
            },
            // A confirmed conditional-write rejection requires a fresh operation.
            // A timeout or uncertain response cannot make this claim reusable.
            Phase::Write
                if self.preview.is_some() && input == json!({"status":"version_conflict"}) =>
            {
                json!({"stop":"confirmation_required"})
            }
            Phase::Write
                if matches!(
                    input.as_array().map(Vec::as_slice),
                    Some([Value::String(_)])
                ) =>
            {
                action_receipt(&input[0])
            }
            Phase::Answer(text, _) if input == "accept" => json!({"complete":text}),
            Phase::Answer(_, reply) => {
                if input == "retry" {
                    self.required_reply = reply.filter(|kind| *kind != Reply::Answer);
                }
                self.repair(&input, None)?
            }
            _ => return Err("unexpected response or closed turn"),
        })
    }

    // Only generation may be retried. Reuse the same tier and existing
    // history. The host already appended the last tool result.
    fn failure(&mut self, failure: Value) -> Value {
        let generation = matches!(self.phase, Phase::Generate);
        self.phase = Phase::End;
        let delay = &failure["retryAfterMs"];
        let ms = match self.flow.recovery(
            generation && failure["replaySafe"] == true,
            failure::reason(&failure).unwrap_or_default(),
            (!delay.is_null()).then(|| delay.as_f64().unwrap_or(f64::NAN)),
        ) {
            Recovery::Shrink if self.snapshots.shrink() => None,
            Recovery::Delay(ms) => Some(ms),
            _ => return json!({"stop":"unavailable"}),
        };
        let mut request = self.request_generation(Value::Null, true);
        if let Some(delay) = ms {
            request["generate"]["delayMs"] = json!(delay);
        }
        request
    }

    // The host owns the input queue. A correction invalidates pending work,
    // not usage, the authorized catalog, provider retry limits or step counts.
    fn steerable(&self) -> bool {
        matches!(
            self.phase,
            Phase::Generate
                | Phase::Normalize(..)
                | Phase::Review(..)
                | Phase::Answer(..)
                | Phase::Read(_)
                | Phase::Preview(_)
        )
    }

    fn redirect(&mut self, text: String) -> Result<Value, &'static str> {
        if !has_text(&text) || !self.steerable() {
            return Err("unexpected steering");
        }
        self.phase = Phase::End;
        // Journal recovery owns neither a model route nor a new budget grant.
        // Keep the correction queued and the original approval untouched.
        if self.tiers.is_empty() {
            return Ok(json!({"stop":"thread_conflict"}));
        }
        self.flow.redirect();
        self.preview = None;
        self.required_reply = None;
        self.correction = None;
        self.rejected_step = false;

        if let Some(op) = &mut self.operation {
            op.question.push('\n');
            op.question.push_str(&text);
        }
        self.snapshots = Default::default();
        let mut next = self.generate(Value::Null);
        if let Some(generate) = next.get_mut("generate") {
            if let Some(dialogue) = &mut self.dialogue {
                dialogue.extend(&text);
                generate["prior"] = json!(dialogue.recent());
            }
            generate["redirect"] = json!(text);
        }
        Ok(next)
    }

    fn stage(&self) -> &'static str {
        match self.phase {
            Phase::Start => "classify",
            Phase::Generate => self.tiers[0],
            _ => "review",
        }
    }

    fn receive(&mut self, receipt: Receipt) -> Result<Value, &'static str> {
        if matches!(self.phase, Phase::End) {
            return Err("closed turn");
        }
        self.set_limits(receipt.max_tokens, None)?;

        // A start receipt may only carry configuration. Charge an actual
        // classifier before any later configuration error can stop the turn.
        let classified = matches!(self.phase, Phase::Start)
            && (receipt.value.get("classification").is_some()
                || receipt.tokens.is_some()
                || !receipt.failure.is_null()
                || !receipt.charge.is_null());
        if matches!(self.phase, Phase::Start) {
            self.usage.rates = receipt.value["rates"].clone();
            if let Some(grant) = receipt.grant.as_ref() {
                self.usage.grant(grant)?;
            }
            if classified {
                self.usage
                    .add("classify", receipt.tokens, &receipt.charge)?;
            }
        } else if receipt.grant.is_some() {
            return Err("unexpected grant");
        }
        if receipt.dialogue.is_some() && !matches!(self.phase, Phase::Start) {
            return Err("unexpected dialogue");
        }
        if receipt.result_bytes.is_some() && !matches!(self.phase, Phase::Read(_)) {
            return Err("unexpected read measurements");
        }
        if let Some(instructions) = receipt.terminal_instructions {
            if !matches!(self.phase, Phase::Start) {
                return Err("unexpected terminal instructions");
            }
            self.terminal_instructions = Some(instructions);
        }
        self.set_limits(None, receipt.max_parallel_reads)?;
        let provider = matches!(
            self.phase,
            Phase::Generate | Phase::Review(..) | Phase::Answer(..)
        );
        if receipt.rejection.is_some()
            && (!matches!(self.phase, Phase::Generate)
                || !receipt.value.is_null()
                || !receipt.failure.is_null())
        {
            return Err("invalid rejection receipt");
        }
        // Host authorization can change during a preview, atomic claim or
        // reconciliation. Close the turn through the usual usage/event path.
        if matches!(
            self.phase,
            Phase::Preview(_) | Phase::Claim(_) | Phase::Write | Phase::Reconcile
        ) && receipt.value.is_null()
            && matches!(
                receipt.failure.as_str(),
                Some("forbidden" | "thread_conflict")
            )
        {
            self.phase = Phase::End;
            return Ok(json!({"stop":receipt.failure}));
        }
        if !receipt.failure.is_null() && (!(provider || classified) || !receipt.value.is_null()) {
            return Err("invalid failure receipt");
        }
        if provider {
            self.usage
                .add(self.stage(), receipt.tokens, &receipt.charge)?;
        }

        if let Some(id) = receipt.operation {
            self.bind(id, receipt.journal.as_ref().ok_or("missing journal")?)?;
        }
        if let Some(journal) = receipt.journal {
            if !matches!(self.phase, Phase::Start) {
                return Err("unexpected journal");
            }
            if journal.budget_scope.is_some() && self.operation.is_none() {
                return Err("missing operation");
            }
            self.journaled = true;
            if !journal.saved.is_null() {
                return Ok(self.recover(journal));
            }
        }

        // Charge the full response, then gate further work. An approved
        // final answer needs no more work, even when its review hit the cap.
        let finished = receipt.steer.is_none()
            && matches!(self.phase, Phase::Answer(..))
            && receipt.value == "accept";
        if !finished && !matches!(self.phase, Phase::Reconcile) && self.usage.exhausted() {
            self.phase = Phase::End;
            return Ok(json!({"stop":"budget_exceeded"}));
        }
        // The provider retry gate owns failures. A correction must never
        // authorize another attempt after an unrecoverable failure.
        if !receipt.failure.is_null() {
            if receipt.steer.is_some() {
                self.phase = Phase::End;
                return Ok(json!({"stop":"unavailable"}));
            }
            return Ok(self.failure(receipt.failure));
        }
        if let Some(text) = receipt.steer {
            return self.redirect(text);
        }
        if let Some(reason) = receipt.rejection {
            return Ok(self.reject(&reason));
        }
        let mut request = self.advance_measured(receipt.value, receipt.result_bytes.as_deref())?;
        if let (Some(dialogue), Some(generate)) = (receipt.dialogue, request.get_mut("generate")) {
            generate["prior"] = json!(dialogue.recent());
            self.dialogue = Some(dialogue);
        }
        Ok(request)
    }
}

pub fn start(remaining: u32, definitions: &str) -> Result<Turn, &'static str> {
    let catalog: Vec<Tool> =
        serde_json::from_str(definitions).map_err(|_| "invalid tool catalog")?;
    for (i, tool) in catalog.iter().enumerate() {
        if !has_text(&tool.name) || catalog[..i].iter().any(|prior| prior.name == tool.name) {
            return Err("empty or duplicate tool name");
        }
    }
    Ok(Turn {
        catalog,
        phase: Phase::Start,
        events: None,
        interrupted_stage: None,
        flow: Flow::new(remaining.into(), 1),
        max_parallel_reads: 2,
        terminal_instructions: None,
        usage: usage::Usage::new(),
        journaled: false,
        operation: None,
        preview: None,
        tiers: Vec::new(),
        correction: None,
        rejected_step: false,
        required_reply: None,
        snapshots: Default::default(),
        dialogue: None,
    })
}

#[cfg(test)]
mod tests;
