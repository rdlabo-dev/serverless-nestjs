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
