//! Host receipts and model proposals accepted by the turn driver.
use crate::dialogue;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Reply {
    Answer,
    Question,
    Limitation,
}

impl Reply {
    pub(super) fn tool(self) -> &'static str {
        match self {
            Self::Question => "ask_user",
            Self::Limitation => "explain_blocker",
            Self::Answer => "answer_question",
        }
    }

    pub(super) fn kind(self) -> &'static str {
        match self {
            Self::Question => "question",
            Self::Limitation => "limitation",
            Self::Answer => "answer",
        }
    }
}

#[derive(Deserialize, Serialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
pub struct Call {
    pub name: String,
    pub args: Value,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Proposal {
    Calls { calls: Vec<Call> },
    Answer { text: String, reply: Option<Reply> },
}

// Usage comes from the host, outside the model-authored proposal.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Receipt {
    pub(super) value: Value,
    pub(super) tokens: Option<u64>,
    pub(super) max_tokens: Option<u64>,
    pub(super) grant: Option<Value>,
    pub(super) max_parallel_reads: Option<u64>,
    pub(super) terminal_instructions: Option<String>,
    #[serde(default)]
    pub(super) charge: Value,
    #[serde(default)]
    pub(super) failure: Value,
    pub(super) rejection: Option<String>,
    pub(super) steer: Option<String>,
    pub(super) result_bytes: Option<Vec<usize>>,
    pub(super) journal: Option<Journal>,
    pub(super) operation: Option<String>,
    pub(super) dialogue: Option<dialogue::Dialogue>,
}

// Supplied only at start. The host binds the journal to one authorized
// operation ID. An absent or malformed entry must never imply permission.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Journal {
    pub(super) question: String,
    #[serde(rename = "budgetScope")]
    pub(super) budget_scope: Option<String>,
    pub(super) saved: Value,
}
