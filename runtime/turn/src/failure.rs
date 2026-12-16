use serde_json::Value;

// Precedence matters when a provider supplies conflicting signals.
pub const SIGNALS: &[(&str, &[u64], &[&str])] = &[
    ("authentication", &[401, 403], &["invalid_api_key"]),
    (
        "context_length_exceeded",
        &[],
        &["context_length_exceeded", "context_window_exceeded"],
    ),
    ("rate_limit", &[429], &["rate_limit_exceeded"]),
    (
        "transient",
        &[502, 503, 504],
        &["server_error", "ECONNRESET", "ETIMEDOUT"],
    ),
    ("invalid_request", &[400, 422], &["invalid_request_error"]),
];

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

pub const MAX_DELAY: u64 = 1000;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Recovery {
    Stop,
    Shrink,
    Wait,
    Delay(u64),
}

// The host checks whether it can replay the operation, and supplies a parsed delay.
pub fn recovery(reason: &str, delay_present: bool) -> Recovery {
    match reason {
        "context_length_exceeded" => Recovery::Shrink,
        "transient" if !delay_present => Recovery::Delay(100),
        "rate_limit" | "transient" if delay_present => Recovery::Wait,
        _ => Recovery::Stop,
    }
}
