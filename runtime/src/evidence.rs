use crate::engine;
use serde_json::{json, Value};

// Project only the portable JSON representation of the completed output.
pub fn compact(value: &Value, bytes: usize) -> Option<Value> {
    if !engine::compact_output(bytes) {
        return None;
    }
    let notice = json!({"completed":true, "outputOmitted":true, "originalBytes":bytes});
    if let Some(fields) = value.as_object() {
        let retained: serde_json::Map<_, _> = fields
            .iter()
            .filter(|(_, field)| {
                engine::retain_field(
                    field.is_boolean(),
                    field.is_number(),
                    field.is_string(),
                    field.as_str().map_or(0, |text| text.encode_utf16().count()),
                )
            })
            .map(|(key, field)| (key.clone(), field.clone()))
            .collect();
        let count = retained.len();
        let mut summary = notice.clone();
        summary["retainedFields"] = Value::Object(retained);
        if engine::keep_summary(bytes, summary.to_string().len(), count) {
            return Some(summary);
        }
    }
    Some(notice)
}
