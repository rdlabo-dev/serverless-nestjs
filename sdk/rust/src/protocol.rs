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

impl Request {
    pub(super) fn decode(wire: Value) -> Result<Self, &'static str> {
        // Untagged deserialization alone would silently pick the first matching step.
        // Count only step keys, leaving runtime metadata such as steerable intact.
        let steps = [
            "complete",
            "execute",
            "generate",
            "review",
            "stop",
            "preview",
            "approve",
            "claim",
            "reconcile",
        ];
        if steps.iter().filter(|key| wire.get(**key).is_some()).count() != 1 {
            return Err("expected one runtime step");
        }
        serde_json::from_value(wire).map_err(|_| "invalid request")
    }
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

#[test]
fn reject_conflicting_steps_but_allow_review_metadata() {
    for conflict in [
        json!({"stop":"max_steps","complete":"partial"}),
        json!({"execute":[],"review":{},"rubric":"check"}),
        json!({"generate":null,"complete":"partial"}),
        json!({"complete":"partial","preview":{}}),
        json!({"execute":[],"claim":{}}),
        json!({"stop":"max_steps","approve":{}}),
        json!({"review":{},"rubric":"check","reconcile":{}}),
        json!({"approve":{}}),
    ] {
        assert!(Request::decode(conflict).is_err());
    }
    assert!(matches!(
        Request::decode(json!({
            "review":{"name":"stock","args":{"sku":"red"}}, "rubric":"check", "steerable":true
        })),
        Ok(Request::Review { .. })
    ));
}
