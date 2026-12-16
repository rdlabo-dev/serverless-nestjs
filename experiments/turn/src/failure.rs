use serde_json::Value;

// Host adapters extract machine signals and parse native headers. Free-form
// provider messages cannot authorize replay or appear in progress events.
pub fn reason(failure: &Value) -> Option<&str> {
    let code = failure["code"].as_str();
    let status = failure["status"].as_u64();
    if matches!(status, Some(401 | 403)) || code == Some("invalid_api_key") {
        Some("authentication")
    } else if matches!(
        code,
        Some("context_length_exceeded" | "context_window_exceeded")
    ) {
        Some("context_length_exceeded")
    } else if status == Some(429) || code == Some("rate_limit_exceeded") {
        Some("rate_limit")
    } else if matches!(status, Some(502..=504))
        || matches!(code, Some("server_error" | "ECONNRESET" | "ETIMEDOUT"))
    {
        Some("transient")
    } else if matches!(status, Some(400 | 422)) || code == Some("invalid_request_error") {
        Some("invalid_request")
    } else if status.is_none() && code.is_none() {
        failure["reason"].as_str()
    } else {
        None
    }
}
