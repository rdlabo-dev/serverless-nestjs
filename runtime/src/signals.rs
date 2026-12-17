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

pub fn failure_index(status: Option<u64>, code: Option<&str>) -> Option<usize> {
    SIGNALS.iter().position(|(_, statuses, codes)| {
        status.is_some_and(|s| statuses.contains(&s)) || code.is_some_and(|c| codes.contains(&c))
    })
}

// Providers also return fractional seconds. Round upward so a retry
// never precedes the requested delay.
pub fn retry_ms(value: &str) -> Option<u64> {
    let seconds: f64 = value.trim().parse().ok()?;
    let ms = (seconds * 1000.0).ceil();
    (seconds >= 0.0 && ms <= crate::limits::MAX as f64).then_some(ms as u64)
}
