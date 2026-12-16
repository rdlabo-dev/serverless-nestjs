use serde_json::{json, Value};

// Match Core compactResult on the portable JSON representation. Never
// present a truncated list as a complete result.
fn compact(value: &Value) -> Option<Value> {
    let bytes = value.to_string().len();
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

// The binding supplies only results of executed reads, grouped in dispatch order.
pub fn reduce(mut results: Value, completed: usize) -> Option<Value> {
    let mut changed = false;
    let mut seen = 0;
    for group in results.as_array_mut()? {
        for value in group.as_array_mut()? {
            seen += 1;
            if let Some(smaller) = compact(value) {
                *value = smaller;
                changed = true;
            }
        }
    }
    (changed && seen == completed).then_some(results)
}
