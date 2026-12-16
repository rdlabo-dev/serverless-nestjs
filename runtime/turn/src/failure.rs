pub use crate::signals::SIGNALS;
use serde_json::Value;
pub fn reason(failure: &Value) -> Option<&str> {
    let code = failure["code"].as_str();
    let status = failure["status"].as_u64();
    if status.is_none() && code.is_none() {
        return failure["reason"].as_str();
    }
    SIGNALS
        .iter()
        .find(|(_, statuses, codes)| {
            status.is_some_and(|s| statuses.contains(&s))
                || code.is_some_and(|c| codes.contains(&c))
        })
        .map(|row| row.0)
}
