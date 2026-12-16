use super::{start, Phase, Turn};
#[cfg(not(target_arch = "wasm32"))]
use pyo3::prelude::*;
use serde_json::json;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

impl Turn {
    pub(super) fn step_json(&mut self, response: &str) -> Result<String, &'static str> {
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
                if self.steerable() {
                    request["steerable"] = json!(true);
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
    module.add_function(wrap_pyfunction!(crate::access::visible_tools, module)?)?;
    module.add_class::<Turn>()
}
