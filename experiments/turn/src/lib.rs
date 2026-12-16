// Private replay slice. The host supplies typed tool definitions and owns all I/O.
// The host must authorize a write after review and before calling its handler.
pub mod access;
mod bindings;
mod budget;
mod dialogue;
mod events;
mod evidence;
mod failure;
mod journal;
#[cfg(all(not(target_arch = "wasm32"), not(feature = "python")))]
mod native;
mod prompts;
mod routing;
mod schema;
mod snapshot;
mod tool;
mod usage;
use tool::{Call, Kind, Scope, Tool};

use prompts::PROMPTS;
#[cfg(all(not(target_arch = "wasm32"), feature = "python"))]
use pyo3::prelude::*;
use serde::Deserialize;
use serde_json::{json, Value};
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
    saved: Value,
}

enum Phase {
    Start,
    Generate,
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
    remaining: u32,
    max_parallel_reads: usize,
    terminal_instructions: Option<String>,
    usage: usage::Usage,
    retried: bool,
    journaled: bool,
    operation: Option<journal::Operation>,
    tiers: Vec<&'static str>,
    correction: Option<String>,
    rejected_step: bool,
    required_reply: Option<Reply>,
    scope: Scope,
    rejected: Vec<Call>,
    completed: Vec<Call>,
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
        matches!(self.phase, Phase::Start) && self.remaining > 0 && !self.usage.exhausted()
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

    fn generate(&mut self, evidence: Value) -> Value {
        if self.remaining == 0 {
            return json!({"stop":"max_steps"});
        }
        self.remaining -= 1;
        self.phase = Phase::Generate;
        let tools: Vec<_> = self
            .scope
            .offered(&self.catalog)
            .filter(|_| self.required_reply.is_none())
            .map(|tool| &tool.name)
            .collect();
        let (replies, required) = self.scope.replies();
        let system = PROMPTS.system(
            self.terminal_instructions.as_deref(),
            !self.catalog.is_empty(),
            replies,
            self.correction.as_deref(),
            self.rejected_step,
            !self.completed.is_empty(),
        );
        let required = self.required_reply.map(Reply::tool).or(required);
        let rejected = match self.scope {
            Scope::Correct(_) => self.rejected.last().map(|call| &call.args),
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
        match verdict.as_str() {
            Some(reason @ ("clarify" | "blocked")) => {
                self.scope = Scope::Reply;
                self.required_reply = Some(if reason == "clarify" {
                    Reply::Question
                } else {
                    Reply::Limitation
                });
            }
            Some("lookup") => {
                if matches!(self.scope, Scope::Reply)
                    || !self.catalog.iter().any(|t| t.kind == Kind::Read)
                {
                    return Ok(json!({"stop":"max_steps"}));
                }
                self.required_reply = None;
                self.scope = Scope::Lookup;
            }
            Some("arguments") => {
                let (call, _) = rejected.ok_or("expected call")?;
                self.scope = Scope::Correct(call.name.clone());
                self.rejected.push(call.clone());
            }
            Some("retry") => {
                self.promote();
                if matches!(self.scope, Scope::Correct(_))
                    || (!self.completed.is_empty()
                        && !matches!(self.scope, Scope::Reply)
                        && !matches!(rejected, Some((_, Kind::Action))))
                {
                    self.scope = if rejected.is_some() {
                        Scope::Lookup
                    } else {
                        Scope::Reads
                    };
                }
            }
            _ => return Err("unsupported verdict"),
        }
        self.rejected_step = true;
        self.correction = verdict.as_str().map(str::to_owned);
        Ok(self.generate(Value::Null))
    }

    fn review(&mut self, calls: Vec<Call>, index: usize, kind: Kind) -> Value {
        if self.rejected.contains(&calls[index]) {
            return json!({"stop": if self.remaining == 0 {"max_steps"} else {"error"}});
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
        let mut request = if self.remaining == 0 {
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
            Proposal::Answer { .. } if matches!(self.scope, Scope::Lookup) => {
                return Ok(self.regenerate())
            }
            Proposal::Answer { text, .. } if !has_text(&text) => {
                return Ok(self.reject("empty_generation"))
            }
            Proposal::Answer { text, reply } if !matches!(self.scope, Scope::Correct(_)) => {
                // A retry of a typed terminal reply keeps its rubric even when
                // the provider omits the kind. Untyped SDK replies stay generic.
                let reply = match self.correction.as_deref() {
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
                return Err("unavailable tool")
            }
            Proposal::Calls { calls } => calls,
        };
        if calls.len() > self.max_parallel_reads {
            return Ok(self.reject("multiple_calls"));
        }
        let Some(kind) = self.scope.validate(&self.catalog, &calls)? else {
            return Ok(self.reject("invalid_call"));
        };
        if matches!(calls.as_slice(), [a, b] if a == b) {
            return Ok(self.reject("duplicate_call"));
        }
        // Skip the whole batch before review if any read was already completed.
        if calls.iter().any(|c| self.completed.contains(c)) {
            return Ok(self.reject("completed_read"));
        }
        Ok(self.review(calls, 0, kind))
    }

    #[cfg(test)]
    fn advance(&mut self, input: Value) -> Result<Value, &'static str> {
        self.advance_measured(input, None)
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
            Phase::Review(calls, index, kind) => match input.as_str() {
                Some("accept") if index + 1 < calls.len() => self.review(calls, index + 1, kind),
                Some("accept") if kind == Kind::Action => {
                    let request = json!({"approve":calls[0]});
                    self.phase = Phase::Approve(calls[0].clone());
                    request
                }
                Some("accept") => {
                    let request = json!({"execute":calls});
                    self.phase = Phase::Read(calls);
                    request
                }
                _ => self.repair(&input, Some((&calls[index], kind)))?,
            },
            Phase::Read(calls)
                if input
                    .as_array()
                    .is_some_and(|values| values.len() == calls.len()) =>
            {
                if matches!(self.scope, Scope::Lookup | Scope::Correct(_)) {
                    self.scope = Scope::Reads;
                }
                self.correction = None;
                self.snapshots.append(&calls, &input, sizes)?;
                self.completed.extend(calls);
                self.rejected.clear();
                self.generate(input)
            }
            Phase::Approve(call) if self.journaled && input == true => {
                let request = json!({"claim":self.record(&call, "claimed")});
                self.phase = Phase::Claim(call);
                request
            }
            Phase::Approve(call) | Phase::Claim(call) if input == true => {
                self.phase = Phase::Write;
                json!({"execute":[call]})
            }
            Phase::Approve(call) if self.operation.is_some() && input == false => {
                json!({"stop":"confirmation_required","pending":self.record(&call, "pending")})
            }
            Phase::Approve(_) => json!({"stop":"confirmation_required"}),
            Phase::Claim(_) => json!({"stop":"thread_conflict"}),
            Phase::Reconcile => match input["status"].as_str() {
                Some("completed") => action_receipt(&input["text"]),
                Some("not_executed") => json!({"stop":"not_executed"}),
                _ => json!({"stop":"thread_conflict"}),
            },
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
        if !generation || self.retried || self.remaining == 0 || failure["replaySafe"] != true {
            return json!({"stop":"unavailable"});
        }
        let (key, value) = match failure::reason(&failure) {
            Some("context_length_exceeded") => {
                if !self.snapshots.shrink() {
                    return json!({"stop":"unavailable"});
                }
                self.retried = true;
                return self.generate(Value::Null);
            }
            Some("transient") if failure["retryAfterMs"].is_null() => ("delayMs", json!(100)),
            Some("transient" | "rate_limit") => {
                let Some(ms) = failure["retryAfterMs"]
                    .as_f64()
                    .filter(|ms| (0.0..=1000.0).contains(ms) && ms.fract() == 0.0)
                else {
                    return json!({"stop":"unavailable"});
                };
                ("delayMs", json!(ms as u64))
            }
            _ => return json!({"stop":"unavailable"}),
        };
        self.retried = true;
        let mut request = self.generate(Value::Null);
        request["generate"][key] = value;
        request
    }

    // The host owns the input queue. A correction invalidates pending work,
    // not usage, the authorized catalog, provider retry limits or step counts.
    fn steerable(&self) -> bool {
        matches!(
            self.phase,
            Phase::Generate | Phase::Review(..) | Phase::Answer(..) | Phase::Read(_)
        )
    }

    fn redirect(&mut self, text: String) -> Result<Value, &'static str> {
        if !has_text(&text) || !self.steerable() {
            return Err("unexpected steering");
        }
        self.phase = Phase::End;
        self.scope = Scope::All;
        self.required_reply = None;
        self.correction = None;
        self.rejected_step = false;
        self.completed.clear();
        self.rejected.clear();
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
        if tool.name.is_empty() || catalog[..i].iter().any(|prior| prior.name == tool.name) {
            return Err("empty or duplicate tool name");
        }
    }
    Ok(Turn {
        catalog,
        phase: Phase::Start,
        events: None,
        interrupted_stage: None,
        remaining,
        max_parallel_reads: 2,
        terminal_instructions: None,
        usage: usage::Usage::new(),
        retried: false,
        journaled: false,
        operation: None,
        tiers: Vec::new(),
        correction: None,
        rejected_step: false,
        required_reply: None,
        scope: Scope::All,
        rejected: vec![],
        completed: vec![],
        snapshots: Default::default(),
        dialogue: None,
    })
}

#[cfg(test)]
mod tests;
