use crate::signals::{SIGNALS, failure_index};
use serde_json::Value;
pub fn reason(failure: &Value) -> Option<&str> {
    let code = failure["code"].as_str();
    let status = failure["status"].as_u64();
    if status.is_none() && code.is_none() {
        return failure["reason"].as_str();
    }
    failure_index(status, code).map(|i| SIGNALS[i].0)
}
