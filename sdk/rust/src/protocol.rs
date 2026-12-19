use serde::{Deserialize, Serialize};
use serde_json::Value;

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
