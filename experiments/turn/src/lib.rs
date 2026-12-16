// Private replay slice. The host supplies typed tool definitions and owns all I/O.
// The host must authorize a write after review and before calling its handler.
mod access;
mod dialogue;
mod evidence;
mod routing;
mod tool;
mod usage;
use tool::{Kind, Tool};

#[cfg(not(target_arch = "wasm32"))]
use pyo3::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::LazyLock;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[derive(Deserialize)]
struct Prompts {
    language: String,
    evidence: String,
    repairs: std::collections::HashMap<String, String>,
    read: String,
    action: String,
    answer: String,
}

static PROMPTS: LazyLock<Prompts> = LazyLock::new(|| {
    serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/prompts.json")))
        .expect("invalid prompt catalog")
});

#[derive(Deserialize, Serialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
struct Call {
    name: String,
    args: Value,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Proposal {
    Calls { calls: Vec<Call> },
    Answer { text: String },
}

enum Scope {
    All,
    Reads,
    Lookup,
    Correct(String),
    Reply,
}

// Usage comes from the host, outside the model-authored proposal.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Receipt {
    value: Value,
    tokens: Option<u64>,
    max_tokens: Option<u64>,
    #[serde(default)]
    charge: Value,
    #[serde(default)]
    failure: Value,
    journal: Option<Journal>,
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
    Review(Vec<Call>, usize),
    Answer(String),
    Read(Vec<Call>),
    Approve(Call),
    Claim(Call),
    Reconcile,
    Write,
    End,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(not(target_arch = "wasm32"), pyclass)]
pub struct Turn {
    catalog: Vec<Tool>,
    phase: Phase,
    remaining: u32,
    usage: usage::Usage,
    retried: bool,
    journaled: bool,
    tiers: Vec<&'static str>,
    correction: Option<String>,
    scope: Scope,
    rejected: Vec<Call>,
    completed: Vec<Call>,
}

impl Turn {
    fn offered(&self) -> impl Iterator<Item = &Tool> {
        self.catalog.iter().filter(|tool| match &self.scope {
            Scope::All => true,
            Scope::Reads | Scope::Lookup => tool.kind == Kind::Read,
            Scope::Correct(name) => tool.name == *name,
            Scope::Reply => false,
        })
    }

    fn is_read(&self, call: &Call) -> bool {
        self.catalog
            .iter()
            .any(|tool| tool.name == call.name && tool.kind == Kind::Read)
    }

    fn generate(&mut self, evidence: Value) -> Value {
        if self.remaining == 0 {
            return json!({"stop":"max_steps"});
        }
        self.remaining -= 1;
        self.phase = Phase::Generate;
        let mut system = PROMPTS.language.clone();
        if !self.catalog.is_empty() {
            system.push(' ');
            system.push_str(&PROMPTS.evidence);
        }
        let repair = self.correction.as_ref().map(|key| &PROMPTS.repairs[key]);
        if let Some(correction) = repair {
            system.push(' ');
            system.push_str(correction);
        }
        let tools: Vec<_> = self.offered().map(|tool| &tool.name).collect();
        // Direct transports represent replies with terminal tools.
        let (replies, required) = match &self.scope {
            Scope::Lookup => (false, None),
            Scope::Correct(name) => (false, Some(name.as_str())),
            Scope::Reply => (
                true,
                match self.correction.as_deref() {
                    Some("clarify") => Some("ask_user"),
                    Some("blocked") => Some("explain_blocker"),
                    _ => None,
                },
            ),
            _ => (true, None),
        };
        json!({"generate":{"system":system, "tier":self.tiers[0], "evidence":evidence, "tools":tools,
            "replies":replies, "required":required, "repair":repair}})
    }

    fn promote(&mut self) {
        if self.tiers.len() > 1 {
            self.tiers.remove(0);
        }
    }

    fn repair(&mut self, verdict: &Value, call: Option<&Call>) -> Result<Value, &'static str> {
        match verdict.as_str() {
            Some("clarify" | "blocked") => self.scope = Scope::Reply,
            Some("lookup") => {
                if matches!(self.scope, Scope::Reply)
                    || !self.catalog.iter().any(|t| t.kind == Kind::Read)
                {
                    return Ok(json!({"stop":"max_steps"}));
                }
                self.scope = Scope::Lookup;
            }
            Some("arguments") => {
                let call = call.ok_or("expected call")?;
                self.scope = Scope::Correct(call.name.clone());
                self.rejected.push(call.clone());
            }
            Some("retry") => {
                self.promote();
                if matches!(self.scope, Scope::Correct(_))
                    || (!self.completed.is_empty()
                        && !matches!(self.scope, Scope::Reply)
                        && call.is_none_or(|call| self.is_read(call)))
                {
                    self.scope = if call.is_some() {
                        Scope::Lookup
                    } else {
                        Scope::Reads
                    };
                }
            }
            _ => return Err("unsupported verdict"),
        }
        self.correction = verdict.as_str().map(str::to_owned);
        Ok(self.generate(Value::Null))
    }

    fn review(&mut self, calls: Vec<Call>, index: usize) -> Value {
        if self.rejected.contains(&calls[index]) {
            return json!({"stop": if self.remaining == 0 {"max_steps"} else {"error"}});
        }
        let rubric = if self.is_read(&calls[index]) {
            &PROMPTS.read
        } else {
            &PROMPTS.action
        };
        let request = json!({"review":calls[index], "rubric":rubric});
        self.phase = Phase::Review(calls, index);
        request
    }

    // A generation that missed a required lookup or repeated a completed
    // read never reached review. Promote the next attempt in either case.
    fn regenerate(&mut self) -> Value {
        self.promote();
        self.generate(Value::Null)
    }

    fn propose(&mut self, proposal: Proposal) -> Result<Value, &'static str> {
        let calls = match proposal {
            Proposal::Answer { .. } if matches!(self.scope, Scope::Lookup) => {
                return Ok(self.regenerate())
            }
            Proposal::Answer { text } if !matches!(self.scope, Scope::Correct(_)) => {
                let request = json!({"review":{"text":text}, "rubric":PROMPTS.answer});
                self.phase = Phase::Answer(text);
                return Ok(request);
            }
            Proposal::Answer { .. } => return Err("expected corrected arguments"),
            Proposal::Calls { calls } => calls,
        };
        if !(1..=2).contains(&calls.len()) || (calls.len() == 2 && calls[0] == calls[1]) {
            return Err("invalid batch");
        }
        for call in &calls {
            let tool = self
                .offered()
                .find(|t| t.name == call.name)
                .ok_or("unavailable tool")?;
            if calls.len() > 1 && tool.kind != Kind::Read {
                return Err("invalid batch");
            }
            if !tool.accepts(&call.args) {
                return Err("invalid arguments");
            }
        }
        // Skip the whole batch before review if any read was already completed.
        if calls.iter().any(|c| self.completed.contains(c)) {
            return Ok(self.regenerate());
        }
        Ok(self.review(calls, 0))
    }

    fn advance(&mut self, input: Value) -> Result<Value, &'static str> {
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
            Phase::Review(calls, index) => match input.as_str() {
                Some("accept") if index + 1 < calls.len() => self.review(calls, index + 1),
                Some("accept") if !self.is_read(&calls[0]) => {
                    let request = json!({"approve":calls[0]});
                    self.phase = Phase::Approve(calls[0].clone());
                    request
                }
                Some("accept") => {
                    let request = json!({"execute":calls});
                    self.phase = Phase::Read(calls);
                    request
                }
                _ => self.repair(&input, Some(&calls[index]))?,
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
                self.completed.extend(calls);
                self.rejected.clear();
                self.generate(input)
            }
            Phase::Approve(call) if self.journaled && input == true => {
                let request = json!({"claim":call});
                self.phase = Phase::Claim(call);
                request
            }
            Phase::Approve(call) | Phase::Claim(call) if input == true => {
                self.phase = Phase::Write;
                json!({"execute":[call]})
            }
            Phase::Approve(_) => json!({"stop":"confirmation_required"}),
            Phase::Claim(_) => json!({"stop":"thread_conflict"}),
            Phase::Reconcile => match input["status"].as_str() {
                Some("completed")
                    if input["text"].as_str().is_some_and(|s| !s.trim().is_empty()) =>
                {
                    json!({"complete":input["text"]})
                }
                Some("not_executed") => json!({"stop":"not_executed"}),
                _ => json!({"stop":"thread_conflict"}),
            },
            Phase::Write
                if matches!(
                    input.as_array().map(Vec::as_slice),
                    Some([Value::String(_)])
                ) =>
            {
                json!({"complete":input[0]})
            }
            Phase::Answer(text) if input == "accept" => json!({"complete":text}),
            Phase::Answer(_) => self.repair(&input, None)?,
            _ => return Err("unexpected response or closed turn"),
        })
    }

    fn recover(&mut self, journal: Journal) -> Value {
        self.phase = Phase::End;
        let mut saved = journal.saved;
        if saved["question"] != journal.question || !saved["call"].is_object() {
            return json!({"stop":"thread_conflict"});
        }
        let Ok(call) = serde_json::from_value::<Call>(saved["call"].take()) else {
            return json!({"stop":"thread_conflict"});
        };
        if !self.catalog.iter().any(|tool| {
            tool.kind == Kind::Action && tool.name == call.name && tool.accepts(&call.args)
        }) {
            return json!({"stop":"thread_conflict"});
        }
        self.phase = Phase::Reconcile;
        json!({"reconcile":call})
    }

    // Only generation may be retried. Reuse the same tier and existing
    // history. The host already appended the last tool result.
    fn failure(&mut self, mut failure: Value) -> Value {
        let generation = matches!(self.phase, Phase::Generate);
        self.phase = Phase::End;
        if !generation || self.retried || self.remaining == 0 || failure["replaySafe"] != true {
            return json!({"stop":"unavailable"});
        }
        let (key, value) = match failure["reason"].as_str() {
            Some("context_length_exceeded") => {
                let Some(results) =
                    evidence::reduce(failure["results"].take(), self.completed.len())
                else {
                    return json!({"stop":"unavailable"});
                };
                ("reduced", results)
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

    fn receive(&mut self, receipt: Receipt) -> Result<Value, &'static str> {
        if matches!(self.phase, Phase::End) {
            return Err("closed turn");
        }
        if receipt.dialogue.is_some() && !matches!(self.phase, Phase::Start) {
            return Err("unexpected dialogue");
        }
        if let Some(limit) = receipt.max_tokens {
            if !matches!(self.phase, Phase::Start) {
                return Err("invalid token limit");
            }
            self.usage.limit(limit)?;
        }

        let provider = matches!(
            self.phase,
            Phase::Generate | Phase::Review(..) | Phase::Answer(_)
        );
        if !receipt.failure.is_null() && (!provider || !receipt.value.is_null()) {
            return Err("invalid failure receipt");
        }
        let classified = matches!(self.phase, Phase::Start)
            && (receipt.value.get("classification").is_some()
                || receipt.tokens.is_some()
                || !receipt.charge.is_null());
        if provider || classified {
            self.usage.add(receipt.tokens, &receipt.charge)?;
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
        let finished = matches!(self.phase, Phase::Answer(_)) && receipt.value == "accept";
        if !finished && !matches!(self.phase, Phase::Reconcile) && self.usage.exhausted() {
            self.phase = Phase::End;
            return Ok(json!({"stop":"budget_exceeded"}));
        }
        if !receipt.failure.is_null() {
            return Ok(self.failure(receipt.failure));
        }
        let mut request = self.advance(receipt.value)?;
        if let (Some(dialogue), Some(generate)) = (receipt.dialogue, request.get_mut("generate")) {
            generate["prior"] = json!(dialogue.recent());
        }
        Ok(request)
    }

    fn step_json(&mut self, response: &str) -> Result<String, &'static str> {
        // Serde also decodes structs from arrays. In particular, [true,null,null]
        // must never count as an explicit approval. Parse directly to retain
        // duplicate-field rejection.
        let result = if response.trim_start().starts_with('{') {
            serde_json::from_str(response)
                .map_err(|_| "invalid receipt")
                .and_then(|receipt| self.receive(receipt))
        } else {
            Err("invalid receipt")
        };
        match result {
            Ok(mut request) => {
                if matches!(self.phase, Phase::End) {
                    request["totalTokens"] = json!(self.usage.tokens);
                    request["cost"] = json!(self.usage.cost());
                }
                Ok(request.to_string())
            }
            Err(error) => {
                self.phase = Phase::End;
                Err(error)
            }
        }
    }
}

fn start(remaining: u32, definitions: &str) -> Result<Turn, &'static str> {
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
        remaining,
        usage: usage::Usage::new(),
        retried: false,
        journaled: false,
        tiers: Vec::new(),
        correction: None,
        scope: Scope::All,
        rejected: vec![],
        completed: vec![],
    })
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl Turn {
    #[wasm_bindgen(constructor)]
    pub fn new(steps: u32, definitions: &str) -> Result<Self, String> {
        start(steps, definitions).map_err(String::from)
    }
    pub fn step(&mut self, response: &str) -> Result<String, String> {
        self.step_json(response).map_err(String::from)
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[pymethods]
impl Turn {
    #[new]
    fn new(steps: u32, definitions: &str) -> PyResult<Self> {
        start(steps, definitions).map_err(pyo3::exceptions::PyValueError::new_err)
    }
    fn step(&mut self, response: &str) -> PyResult<String> {
        self.step_json(response)
            .map_err(pyo3::exceptions::PyValueError::new_err)
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[pymodule]
fn _turn(module: &Bound<'_, PyModule>) -> PyResult<()> {
    module.add_function(wrap_pyfunction!(access::visible_tools, module)?)?;
    module.add_class::<Turn>()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inventory() -> Turn {
        start(
            5,
            r#"[
          {"name":"stock","kind":"read","fields":{"sku":"string"}},
          {"name":"reserve","kind":"action","fields":{"sku":"string"}}
        ]"#,
        )
        .unwrap()
    }

    #[test]
    fn reply_only_survives_retries_and_cannot_reopen_tools() {
        for verdict in ["clarify", "blocked"] {
            let mut turn = inventory();
            turn.advance(Value::Null).unwrap();
            let answer = json!({"text":"Which wine?"});
            turn.advance(answer.clone()).unwrap();
            for response in [verdict, "retry"] {
                let request = turn.advance(json!(response)).unwrap();
                assert_eq!(request["generate"]["tools"], json!([]));
                turn.advance(answer.clone()).unwrap();
            }
            assert_eq!(
                turn.advance(json!("lookup")).unwrap(),
                json!({"stop":"max_steps"})
            );
        }
    }

    #[test]
    fn reject_writes_even_if_the_model_ignores_the_repair() {
        for verdict in ["clarify", "blocked", "lookup"] {
            let mut turn = inventory();
            turn.advance(Value::Null).unwrap();
            turn.advance(json!({"text":"12"})).unwrap();
            turn.advance(json!(verdict)).unwrap();
            if verdict == "lookup" {
                let next = turn.advance(json!({"text":"12"})).unwrap();
                assert_eq!(next["generate"]["tools"], json!(["stock"]));
                assert_eq!(next["generate"]["tier"], "reasoning");
            }
            let write = json!({"calls":[{"name":"reserve","args":{"sku":"red"}}]});
            assert!(turn.advance(write).is_err());
        }
    }

    #[test]
    fn malformed_approval_receipts_close_the_turn() {
        for receipt in [
            r#"[true,null,null]"#,
            r#"{"value":false,"value":true}"#,
            "true",
        ] {
            let mut turn = inventory();
            turn.step_json(r#"{"value":null}"#).unwrap();
            turn.step_json(r#"{"value":{"calls":[{"name":"reserve","args":{"sku":"red"}}]}}"#)
                .unwrap();
            let approval = turn.step_json(r#"{"value":"accept"}"#).unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&approval).unwrap()["approve"]["name"],
                "reserve"
            );
            assert_eq!(turn.step_json(receipt).unwrap_err(), "invalid receipt");
            assert_eq!(
                turn.step_json(r#"{"value":true}"#).unwrap_err(),
                "closed turn"
            );
        }
    }

    #[test]
    fn review_never_approves_a_write() {
        for decision in [
            Value::Null,
            json!(false),
            json!(1),
            json!("true"),
            json!({"approved":true}),
        ] {
            let mut turn = inventory();
            let call = json!({"name":"reserve","args":{"sku":"red"}});
            turn.advance(Value::Null).unwrap();
            turn.advance(json!({"calls":[call]})).unwrap();
            assert_eq!(
                turn.advance(json!("accept")).unwrap(),
                json!({"approve":call})
            );
            assert_eq!(
                turn.advance(decision).unwrap(),
                json!({"stop":"confirmation_required"})
            );
            assert!(turn.advance(json!(true)).is_err());
        }
    }

    #[test]
    fn a_write_receipt_closes_the_turn_even_if_malformed() {
        for receipt in [json!(["Reserved red."]), Value::Null] {
            let mut turn = inventory();
            turn.advance(Value::Null).unwrap();
            turn.advance(json!({"calls":[{"name":"reserve","args":{"sku":"red"}}]}))
                .unwrap();
            let approval = turn.advance(json!("accept")).unwrap();
            let dispatch = turn.advance(json!(true)).unwrap();
            assert_eq!(dispatch, json!({"execute":[approval["approve"]]}));
            assert_eq!(turn.advance(receipt.clone()).is_ok(), receipt.is_array());
            assert!(turn.advance(Value::Null).is_err());
        }
    }

    #[test]
    fn reject_positional_calls_and_ambiguous_tools() {
        assert!(start(
            1,
            r#"[
            {"name":"stock","kind":"read","fields":{}},
            {"name":"stock","kind":"action","fields":{}}
        ]"#
        )
        .is_err());
        let mut turn = inventory();
        turn.advance(Value::Null).unwrap();
        assert!(turn
            .advance(json!({"calls":[["stock", {"sku":"red"}]]}))
            .is_err());
    }

    #[test]
    fn reject_mixed_or_duplicate_batches_before_review() {
        for name in ["reserve", "stock"] {
            let mut turn = start(
                5,
                r#"[
              {"name":"stock","kind":"read","fields":{"sku":"string","qty":"integer"}},
              {"name":"reserve","kind":"action","fields":{"sku":"string","qty":"integer"}}
            ]"#,
            )
            .unwrap();
            turn.advance(Value::Null).unwrap();
            let batch = json!({"calls":[{"name":"stock","args":{"sku":"red","qty":2}},
                                        {"name":name,"args":{"qty":2,"sku":"red"}}]});
            assert!(turn.advance(batch).is_err());
        }
    }
}
