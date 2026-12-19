use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

// Deserialize only host requests supported by the read-only agent.
// The raw Turn API remains available for the complete protocol.
#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum Request {
    Complete { complete: String },
    Execute { execute: Vec<Value> },
    Generate { generate: Generation },
    Review { review: Value, rubric: String },
    Stop { stop: String },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Generation {
    #[serde(skip_serializing)]
    pub(super) view: View,
    system: String,
    pub(super) tools: Vec<String>,
    max_parallel_reads: u64,
    replies: Value,
    required: Value,
    rejected_arguments: Value,
}

#[derive(Deserialize)]
pub(super) struct View {
    pub(super) generation: Value,
    pub(super) review: Value,
}

// The runtime omits hidden indices and uses null for unchanged results.
pub(super) fn evidence(read_results: &[(Value, Value)], projection: &Value) -> Value {
    Value::Array(
        read_results
            .iter()
            .enumerate()
            .filter_map(|(i, (call, original))| {
                let replacement = projection.get(i.to_string())?;
                let result = if replacement.is_null() {
                    original
                } else {
                    replacement
                };
                Some(json!({"call":call,"result":result}))
            })
            .collect(),
    )
}
