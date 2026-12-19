use super::{Phase, Turn};
#[cfg(all(not(target_arch = "wasm32"), feature = "python"))]
use pyo3::prelude::*;
use serde_json::{Value, json};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

impl Turn {
    pub fn step_json(&mut self, response: &str) -> Result<String, &'static str> {
        // Serde also decodes structs from arrays. In particular, [true,null,null]
        // must never count as an explicit approval. Parse directly to retain
        // duplicate-field rejection.
        let receipt = if response.trim_start().starts_with('{') {
            serde_json::from_str(response).map_err(|_| "invalid receipt")
        } else {
            Err("invalid receipt")
        };
        self.step_receipt(receipt, Some(response))
            .map(|request| request.to_string())
    }

    /// A local host can return the value without serializing a receipt envelope.
    pub fn step_value(&mut self, value: Value) -> Result<Value, &'static str> {
        self.step_receipt(
            Ok(super::Receipt {
                value,
                ..Default::default()
            }),
            None,
        )
    }

    fn step_receipt(
        &mut self,
        receipt: Result<super::Receipt, &'static str>,
        raw: Option<&str>,
    ) -> Result<Value, &'static str> {
        let attempts = self.usage.attempts.len();
        let stage = self.stage();
        let provider = matches!(
            self.phase,
            Phase::Generate | Phase::Review(..) | Phase::Answer(..)
        );
        let failed = receipt.as_ref().is_ok_and(|r| !r.failure.is_null());
        let result = receipt.and_then(|r| self.receive(r));
        match result {
            Ok(mut request) => {
                if matches!(self.phase, Phase::End) {
                    request["usage"] = self.usage.summary();
                    if request["stop"] == "max_steps" {
                        request["errorCode"] = json!("exhausted");
                    }
                }
                if self.steerable() {
                    request["steerable"] = json!(true);
                }
                if let Some(events) = &mut self.events {
                    events.transition(&mut request, failed);
                }
                Ok(request)
            }
            Err(error) => {
                if self.usage.attempts.len() == attempts {
                    // A bad token count must not erase a known provider charge.
                    // A static start request, in contrast, performed no inference.
                    let raw = raw
                        .and_then(|text| serde_json::from_str::<Value>(text).ok())
                        .unwrap_or_default();
                    let classified = stage == "classify"
                        && (raw.get("tokens").is_some()
                            || raw.get("charge").is_some()
                            || raw["value"].get("classification").is_some());
                    if provider || classified {
                        let tokens = raw["tokens"]
                            .as_u64()
                            .filter(|n| *n <= super::limits::MAX - self.usage.known_tokens);
                        self.usage.record(stage, tokens, &raw["charge"])?;
                    }
                }
                self.phase = Phase::End;
                Err(error)
            }
        }
    }
}

#[cfg(any(target_arch = "wasm32", feature = "python"))]
fn public_preview(data: &str) -> Option<String> {
    let mut value: serde_json::Value = serde_json::from_str(data).ok()?;
    if !super::journal::valid_preview(&value) {
        return None;
    }
    value.as_object_mut()?.remove("revision");
    Some(value.to_string())
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl Turn {
    pub fn attempts(&self) -> String {
        serde_json::to_string(&self.usage.attempts).unwrap()
    }
    pub fn public_preview(data: &str) -> Option<String> {
        public_preview(data)
    }
    pub fn failure_reason(data: &str) -> Option<String> {
        let failure = serde_json::from_str(data).ok()?;
        super::failure::reason(&failure).map(str::to_owned)
    }
    #[wasm_bindgen(js_name = canClassify)]
    pub fn can_classify_js(&self) -> bool {
        self.can_classify()
    }
    pub fn watch(&mut self) {
        if matches!(self.phase, Phase::Start) {
            self.events = Some(Default::default());
        }
    }
    pub fn selection(&mut self, step: f64, name: &str) -> Option<String> {
        self.notice(step, name)
    }
    pub fn finish(&mut self, cancelled: bool) -> String {
        self.interrupt(cancelled)
    }
    #[wasm_bindgen(js_name = configured)]
    pub fn configured_js(limits: &str, definitions: &str) -> Result<Self, String> {
        Self::configured(limits, definitions).map_err(String::from)
    }

    #[wasm_bindgen(constructor)]
    pub fn new(steps: u32, definitions: &str) -> Result<Self, String> {
        super::start(steps, definitions).map_err(String::from)
    }
    pub fn budget(&self, data: &str) -> Result<String, String> {
        self.transact(data).map_err(String::from)
    }
    pub fn step(&mut self, response: &str) -> Result<String, String> {
        self.step_json(response).map_err(String::from)
    }
}

#[cfg(all(not(target_arch = "wasm32"), feature = "python"))]
#[pymethods]
impl Turn {
    fn attempts(&self) -> String {
        serde_json::to_string(&self.usage.attempts).unwrap()
    }

    // A direct call already has a target. Enter the same journal and approval
    // phases as a reviewed action without manufacturing a model receipt.
    fn begin_action(&mut self, operation: String, call: &str, saved: &str) -> PyResult<String> {
        use pyo3::exceptions::PyValueError;
        let invalid = || PyValueError::new_err("invalid action");
        let call: super::Call = serde_json::from_str(call).map_err(|_| invalid())?;
        if !matches!(self.phase, Phase::Start)
            || !self.catalog.iter().any(|tool| {
                tool.name == call.name
                    && tool.contract_version.is_some()
                    && tool.accepts(&call.args)
            })
        {
            return Err(invalid());
        }
        let journal = super::Journal {
            question: format!("tools/call {}", call.name),
            saved: serde_json::from_str(saved).map_err(|_| invalid())?,
            budget_scope: None,
        };
        self.bind(operation, &journal)
            .map_err(PyValueError::new_err)?;
        self.journaled = true;
        let next = if journal.saved.is_null() {
            self.preview_or_approve(call)
        } else if journal.saved["call"] == json!(call) {
            self.recover(journal)
        } else {
            self.phase = Phase::End;
            json!({"stop":"thread_conflict"})
        };
        Ok(next.to_string())
    }

    #[staticmethod]
    fn public_preview(data: &str) -> PyResult<String> {
        public_preview(data)
            .ok_or_else(|| pyo3::exceptions::PyValueError::new_err("invalid preview"))
    }

    #[pyo3(name = "can_classify")]
    fn can_classify_py(&self) -> bool {
        self.can_classify()
    }
    fn watch(&mut self) {
        if matches!(self.phase, Phase::Start) {
            self.events = Some(Default::default());
        }
    }
    fn selection(&mut self, step: f64, name: &str) -> Option<String> {
        self.notice(step, name)
    }
    fn finish(&mut self, cancelled: bool) -> String {
        self.interrupt(cancelled)
    }
    #[staticmethod]
    fn retry_after(seconds: &str) -> Option<u64> {
        super::signals::retry_ms(seconds)
    }
    #[staticmethod]
    fn failure_reason(data: &str) -> Option<String> {
        let failure = serde_json::from_str(data).ok()?;
        super::failure::reason(&failure).map(str::to_owned)
    }

    #[staticmethod]
    #[pyo3(name = "configured")]
    fn configured_py(limits: &str, definitions: &str) -> PyResult<Self> {
        Self::configured(limits, definitions).map_err(pyo3::exceptions::PyValueError::new_err)
    }

    #[new]
    fn new(steps: u32, definitions: &str) -> PyResult<Self> {
        super::start(steps, definitions).map_err(pyo3::exceptions::PyValueError::new_err)
    }
    fn budget(&self, data: &str) -> PyResult<String> {
        self.transact(data)
            .map_err(pyo3::exceptions::PyValueError::new_err)
    }
    fn step(&mut self, response: &str) -> PyResult<String> {
        self.step_json(response)
            .map_err(pyo3::exceptions::PyValueError::new_err)
    }
}

#[cfg(any(target_arch = "wasm32", feature = "python"))]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(all(not(target_arch = "wasm32"), feature = "python"), pyfunction)]
pub fn chat_previews(input: &str) -> Option<String> {
    crate::chat_previews::pairs(input)
}

#[cfg(all(not(target_arch = "wasm32"), feature = "python"))]
#[pyfunction]
fn read_summaries(input: &str) -> Option<String> {
    crate::read_summaries::summarize(input)
}

#[cfg(any(target_arch = "wasm32", feature = "python"))]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(
    all(not(target_arch = "wasm32"), feature = "python"),
    pyfunction(signature = (schema, arguments, *, output=false))
)]
pub fn accepts_arguments(schema: &str, arguments: &str, output: bool) -> bool {
    let Ok(node) = serde_json::from_str(schema) else {
        return false;
    };
    let Some(shape) = crate::schema::Schema::compile(&node, output) else {
        return false;
    };
    serde_json::from_str(arguments).is_ok_and(|args| shape.accepts(&args))
}

#[cfg(any(target_arch = "wasm32", feature = "python"))]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(
    all(not(target_arch = "wasm32"), feature = "python"),
    pyfunction(signature = (source, version, cursor=None))
)]
pub fn page_result(source: &str, version: &str, cursor: Option<String>) -> String {
    let page = crate::page::page_result(source, version, cursor.as_deref());
    json!({
        "text": page.text,
        "nextCursor": page.next_cursor,
        "restarted": page.restarted,
    })
    .to_string()
}

#[cfg(any(target_arch = "wasm32", feature = "python"))]
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
#[cfg_attr(all(not(target_arch = "wasm32"), feature = "python"), pyfunction)]
pub fn resume_decision(
    state: &str,
    approved: bool,
    same_target: bool,
    has_receipt: bool,
) -> String {
    // Journal expiry is checked by the host at approval and atomic claim.
    crate::interrupt::resume(state, approved, same_target, false, has_receipt).to_owned()
}

#[cfg(all(not(target_arch = "wasm32"), feature = "python"))]
#[pymodule]
fn _turn(module: &Bound<'_, PyModule>) -> PyResult<()> {
    module.add_function(wrap_pyfunction!(crate::access::can_delegate, module)?)?;
    module.add_function(wrap_pyfunction!(chat_previews, module)?)?;
    module.add_function(wrap_pyfunction!(read_summaries, module)?)?;
    module.add_function(wrap_pyfunction!(accepts_arguments, module)?)?;
    module.add_function(wrap_pyfunction!(page_result, module)?)?;
    module.add_function(wrap_pyfunction!(resume_decision, module)?)?;
    module.add_class::<Turn>()
}
