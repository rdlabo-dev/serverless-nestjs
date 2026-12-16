use serde_json::{json, Value};

// Match Core compactResult on the portable JSON representation. Never
// present a truncated list as a complete result.
pub fn compact(value: &Value, bytes: usize) -> Option<Value> {
    if bytes < 192 {
        return None;
    }
    let notice = json!({"completed":true, "outputOmitted":true, "originalBytes":bytes});
    if let Some(fields) = value.as_object() {
        let retained: serde_json::Map<_, _> = fields
            .iter()
            .filter(|(_, field)| match field {
                Value::Bool(_) | Value::Number(_) => true,
                Value::String(text) => text.encode_utf16().count() <= 64,
                _ => false,
            })
            .map(|(key, field)| (key.clone(), field.clone()))
            .collect();
        if !retained.is_empty() {
            let mut summary = notice.clone();
            summary["retainedFields"] = Value::Object(retained);
            if summary.to_string().len() * 2 < bytes {
                return Some(summary);
            }
        }
    }
    Some(notice)
}
