// Private replay slice. The host supplies validated proposals and owns all I/O.
// This fixture catalog has a single read and a single pre-approved local action.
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

#[derive(Default)]
enum Phase {
    #[default]
    Start,
    Generate,
    Review(Vec<Call>, usize),
    Answer(String),
    Read(usize),
    Write,
    End,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(not(target_arch = "wasm32"), pyclass)]
pub struct Turn {
    read: String,
    action: String,
    phase: Phase,
    remaining: u32,
    promoted: bool,
    rejected: Vec<Call>,
}

impl Turn {
    fn generate(&mut self, evidence: Value) -> Value {
        if self.remaining == 0 {
            return json!({"stop":"max_steps"});
        }
        self.remaining -= 1;
        self.phase = Phase::Generate;
        json!({"generate":{"promoted":self.promoted, "evidence":evidence}})
    }

    fn review(&mut self, calls: Vec<Call>, index: usize) -> Value {
        if self.rejected.contains(&calls[index]) {
            return json!({"stop": if self.remaining == 0 {"max_steps"} else {"error"}});
        }
        let request = json!({"review":calls[index]});
        self.phase = Phase::Review(calls, index);
        request
    }

    fn advance(&mut self, input: Value) -> Result<Value, &'static str> {
        // Consume the pending operation before crossing back into the host.
        // A malformed receipt must never reopen a write.
        let phase = std::mem::replace(&mut self.phase, Phase::End);
        Ok(match phase {
            Phase::Start if input.is_null() => self.generate(Value::Null),
            Phase::Generate => {
                match serde_json::from_value(input).map_err(|_| "invalid proposal")? {
                    Proposal::Calls { calls } => {
                        if !matches!(calls.len(), 1..=2)
                            || !(calls.iter().all(|c| c.name == self.read)
                                || (calls.len() == 1 && calls[0].name == self.action))
                            || (calls.len() == 2 && calls[0] == calls[1])
                        {
                            return Err("invalid batch");
                        }
                        self.review(calls, 0)
                    }
                    Proposal::Answer { text } => {
                        let request = json!({"review":{"text":text}});
                        self.phase = Phase::Answer(text);
                        request
                    }
                }
            }
            Phase::Review(calls, index) => match input.as_str() {
                Some("accept") if index + 1 < calls.len() => self.review(calls, index + 1),
                Some("accept") => {
                    self.phase = if calls[0].name == self.action {
                        Phase::Write
                    } else {
                        Phase::Read(calls.len())
                    };
                    json!({"execute":calls})
                }
                Some("arguments") => {
                    self.rejected.push(calls[index].clone());
                    self.generate(Value::Null)
                }
                Some("retry") => {
                    self.promoted = true;
                    self.generate(Value::Null)
                }
                _ => return Err("unsupported verdict"),
            },
            Phase::Read(count) if input.as_array().is_some_and(|values| values.len() == count) => {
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

fn start(remaining: u32, read: String, action: String) -> Turn {
    Turn {
        read,
        action,
        phase: Phase::Start,
        remaining,
        promoted: false,
        rejected: vec![],
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl Turn {
    #[wasm_bindgen(constructor)]
    pub fn new(steps: u32, read: String, action: String) -> Self {
        start(steps, read, action)
    }
    pub fn step(&mut self, response: &str) -> Result<String, String> {
        self.step_json(response).map_err(String::from)
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[pymethods]
impl Turn {
    #[new]
    fn new(steps: u32, read: String, action: String) -> Self {
        start(steps, read, action)
    }
    fn step(&mut self, response: &str) -> PyResult<String> {
        self.step_json(response)
            .map_err(pyo3::exceptions::PyValueError::new_err)
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[pymodule]
fn turn_probe(module: &Bound<'_, PyModule>) -> PyResult<()> {
    module.add_class::<Turn>()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_write_receipt_closes_the_turn_even_if_malformed() {
        for receipt in [json!(["Reserved red."]), Value::Null] {
            let mut turn = start(5, "stock".into(), "reserve".into());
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
            let mut turn = start(5, "stock".into(), "reserve".into());
            turn.advance(Value::Null).unwrap();
            let batch = json!({"calls":[{"name":"stock","args":{"sku":"red","qty":2}},
                                        {"name":name,"args":{"qty":2,"sku":"red"}}]});
            assert!(turn.advance(batch).is_err());
        }
    }
}
