use serde_json::Value;

// A business journal may contain a state without an authoritative receipt.
// Only acknowledge a completed action when the host actually has that receipt.
pub fn resume(
    state: &str,
    approved: bool,
    same_target: bool,
    expired: bool,
    has_receipt: bool,
) -> &'static str {
    if !same_target {
        return "mismatch";
    }
    match (state, approved) {
        ("pending", _) if expired => "expired",
        ("pending", true) => "approve",
        ("pending", false) => "decline",
        ("completed", true) if has_receipt => "acknowledge",
        ("declined", false) => "acknowledge",
        _ => "conflict",
    }
}

pub const MAX_BYTES: usize = 16 * 1024;

// Match String.trim in the TypeScript contract, including the byte order mark.
fn has_text(value: &str) -> bool {
    value
        .chars()
        .any(|c| c != '\u{feff}' && (!c.is_whitespace() || c == '\u{85}'))
}

pub fn valid_preview(value: &Value, with_revision: bool, bytes: usize) -> bool {
    if bytes > MAX_BYTES {
        return false;
    }
    let Some(fields) = value.as_object() else {
        return false;
    };
    let revision_matches = match fields.get("revision") {
        Some(revision) => with_revision && revision.as_str().is_some_and(has_text),
        None => !with_revision,
    };
    revision_matches
        && fields.keys().all(|key| {
            matches!(
                key.as_str(),
                "revision" | "summary" | "changes" | "warnings"
            )
        })
        && value["summary"].as_str().is_some_and(has_text)
        && value["changes"].as_object().is_some_and(|changes| {
            changes.values().all(|change| {
                change.as_object().is_some_and(|pair| {
                    !pair.is_empty()
                        && pair
                            .keys()
                            .all(|key| matches!(key.as_str(), "before" | "after"))
                })
            })
        })
        && fields.get("warnings").is_none_or(|warnings| {
            warnings
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_string))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resume_requires_the_same_target_and_a_definitive_outcome() {
        for approved in [true, false] {
            assert_eq!(resume("pending", approved, false, false, true), "mismatch");
            assert_eq!(resume("pending", approved, true, true, true), "expired");
            for state in ["claimed", "expired", "invalidated", "unknown"] {
                assert_eq!(resume(state, approved, true, false, true), "conflict");
            }
        }
        assert_eq!(resume("completed", true, true, false, false), "conflict");
        assert_eq!(resume("completed", true, true, false, true), "acknowledge");
        assert_eq!(resume("declined", false, true, false, false), "acknowledge");
        assert_eq!(resume("declined", true, true, false, false), "conflict");
    }

    #[test]
    fn only_private_previews_carry_a_revision() {
        let mut display = json!({"summary":"Book", "changes":{}});
        assert!(valid_preview(&display, false, MAX_BYTES));
        assert!(!valid_preview(&display, false, MAX_BYTES + 1));
        assert!(!valid_preview(&display, true, MAX_BYTES));
        display["revision"] = json!("r1");
        assert!(!valid_preview(&display, false, MAX_BYTES));
        assert!(valid_preview(&display, true, MAX_BYTES));
        display["revision"] = json!("\u{feff}");
        assert!(!valid_preview(&display, true, MAX_BYTES));
    }
}
