// Private replay slice. The host supplies validated proposals and owns all I/O.
// The host must authorize a write after review and before calling its handler.
#[cfg(not(target_arch = "wasm32"))]
use pyo3::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

#[derive(Deserialize, Serialize, PartialEq, Clone)]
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

enum Phase {
    Start,
    Generate,
    Review(Vec<Call>, usize),
    Answer(String),
    Read(Vec<Call>),
    Write,
    End,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(not(target_arch = "wasm32"), pyclass)]
pub struct Turn {
    reads: Vec<String>,
    actions: Vec<String>,
    phase: Phase,
    remaining: u32,
    promoted: bool,
    needs_read: bool,
    rejected: Vec<Call>,
    completed: Vec<Call>,
}

impl Turn {
    fn generate(&mut self, evidence: Value) -> Value {
        if self.remaining == 0 {
            return json!({"stop":"max_steps"});
        }
        self.remaining -= 1;
        self.phase = Phase::Generate;
        let tools: Vec<_> = match self.rejected.last() {
            Some(call) => vec![&call.name],
            None => self.reads.iter().chain(&self.actions).collect(),
        };
        json!({"generate":{"promoted":self.promoted, "evidence":evidence, "tools":tools}})
    }

    fn retry(&mut self, call: Option<&Call>) -> Value {
        self.promoted = true;
        if !self.completed.is_empty() && call.is_none_or(|c| self.reads.contains(&c.name)) {
            // Retrying an answer can reuse evidence. Retrying a lookup still
            // requires a successful read before we can consider an answer.
            self.needs_read = call.is_some();
            self.actions.clear();
        }
        self.generate(Value::Null)
    }

    fn review(&mut self, calls: Vec<Call>, index: usize) -> Value {
        if self.rejected.contains(&calls[index]) {
            return json!({"stop": if self.remaining == 0 {"max_steps"} else {"error"}});
        }
        let request = json!({"review":calls[index]});
        self.phase = Phase::Review(calls, index);
        request
    }

    fn propose(&mut self, proposal: Proposal) -> Result<Value, &'static str> {
        let calls = match proposal {
            Proposal::Answer { .. } if self.needs_read => return Ok(self.generate(Value::Null)),
            Proposal::Answer { text } if self.rejected.is_empty() => {
                let request = json!({"review":{"text":text}});
                self.phase = Phase::Answer(text);
                return Ok(request);
            }
            Proposal::Answer { .. } => return Err("expected corrected arguments"),
            Proposal::Calls { calls } => calls,
        };
        let allowed = match calls.as_slice() {
            [one] => self.reads.contains(&one.name) != self.actions.contains(&one.name),
            [a, b] => {
                a != b
                    && calls
                        .iter()
                        .all(|c| self.reads.contains(&c.name) && !self.actions.contains(&c.name))
            }
            _ => false,
        };
        if !allowed
            || self
                .rejected
                .last()
                .is_some_and(|prior| calls.iter().any(|c| c.name != prior.name))
        {
            return Err("invalid batch");
        }
        // Skip the whole batch before review if any read was already completed.
        if calls.iter().any(|c| self.completed.contains(c)) {
            self.promoted = true;
            return Ok(self.generate(Value::Null));
        }
        Ok(self.review(calls, 0))
    }

    fn advance(&mut self, input: Value) -> Result<Value, &'static str> {
        // Consume the pending operation before crossing back into the host.
        // A malformed receipt must never reopen a write.
        let phase = std::mem::replace(&mut self.phase, Phase::End);
        Ok(match phase {
            Phase::Start if input.is_null() => self.generate(Value::Null),
            Phase::Generate => {
                self.propose(serde_json::from_value(input).map_err(|_| "invalid proposal")?)?
            }
            Phase::Review(calls, index) => match input.as_str() {
                Some("accept") if index + 1 < calls.len() => self.review(calls, index + 1),
                Some("accept") => {
                    let request = json!({"execute":calls});
                    self.phase = if self.actions.contains(&calls[0].name) {
                        Phase::Write
                    } else {
                        Phase::Read(calls)
                    };
                    request
                }
                Some("arguments") => {
                    // Correcting a lookup must not reopen writes after it succeeds.
                    if self.reads.contains(&calls[index].name) {
                        self.actions.clear();
                    }
                    self.rejected.push(calls[index].clone());
                    self.generate(Value::Null)
                }
                Some("retry") => self.retry(Some(&calls[index])),
                _ => return Err("unsupported verdict"),
            },
            Phase::Read(calls)
                if input
                    .as_array()
                    .is_some_and(|values| values.len() == calls.len()) =>
            {
                self.needs_read = false;
                self.completed.extend(calls);
                self.rejected.clear();
                self.generate(input)
            }
            Phase::Write
                if matches!(
                    input.as_array().map(Vec::as_slice),
                    Some([Value::String(_)])
                ) =>
            {
                json!({"complete":input[0]})
            }
            Phase::Answer(_) if input == "retry" => self.retry(None),
            Phase::Answer(text) if input == "accept" => json!({"complete":text}),
            _ => return Err("unexpected response or closed turn"),
        })
    }

    fn step_json(&mut self, response: &str) -> Result<String, &'static str> {
        let input = serde_json::from_str(response).map_err(|_| {
            self.phase = Phase::End;
            "invalid JSON"
        })?;
        self.advance(input).map(|v| v.to_string())
    }
}

fn start(remaining: u32, reads: Vec<String>, actions: Vec<String>) -> Turn {
    Turn {
        reads,
        actions,
        phase: Phase::Start,
        remaining,
        promoted: false,
        needs_read: false,
        rejected: vec![],
        completed: vec![],
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl Turn {
    #[wasm_bindgen(constructor)]
    pub fn new(steps: u32, reads: Vec<String>, actions: Vec<String>) -> Self {
        start(steps, reads, actions)
    }
    pub fn step(&mut self, response: &str) -> Result<String, String> {
        self.step_json(response).map_err(String::from)
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[pymethods]
impl Turn {
    #[new]
    fn new(steps: u32, reads: Vec<String>, actions: Vec<String>) -> Self {
        start(steps, reads, actions)
    }
    fn step(&mut self, response: &str) -> PyResult<String> {
        self.step_json(response)
            .map_err(pyo3::exceptions::PyValueError::new_err)
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[pymodule]
fn _turn(module: &Bound<'_, PyModule>) -> PyResult<()> {
    module.add_class::<Turn>()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_write_receipt_closes_the_turn_even_if_malformed() {
        for receipt in [json!(["Reserved red."]), Value::Null] {
            let mut turn = start(5, vec!["stock".into()], vec!["reserve".into()]);
            turn.advance(Value::Null).unwrap();
            turn.advance(json!({"calls":[{"name":"reserve","args":{"sku":"red"}}]}))
                .unwrap();
            assert!(turn
                .advance(json!("accept"))
                .unwrap()
                .get("execute")
                .is_some());
            assert_eq!(turn.advance(receipt.clone()).is_ok(), receipt.is_array());
            assert!(turn.advance(Value::Null).is_err());
        }
    }

    #[test]
    fn reject_mixed_or_duplicate_batches_before_review() {
        for name in ["reserve", "stock"] {
            let mut turn = start(5, vec!["stock".into()], vec!["reserve".into()]);
            turn.advance(Value::Null).unwrap();
            let batch = json!({"calls":[{"name":"stock","args":{"sku":"red","qty":2}},
                                        {"name":name,"args":{"qty":2,"sku":"red"}}]});
            assert!(turn.advance(batch).is_err());
        }
    }
}
