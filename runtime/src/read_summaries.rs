// Bindings supply ordered public field names, never examples or values.
use serde_json::Value;

fn names(fields: &Value) -> Option<String> {
    Some(
        fields
            .as_array()?
            .iter()
            .map(Value::as_str)
            .collect::<Option<Vec<_>>>()?
            .join(", "),
    )
}

pub fn summarize(input: &str) -> Option<String> {
    let reads: Vec<Value> = serde_json::from_str(input).ok()?;
    if reads.len() < 2 || reads.iter().all(|read| read[2].is_null()) {
        return None;
    }
    let mut lines = Vec::new();
    let mut units = 0;
    for read in reads {
        let mut line = format!(
            "{}({})",
            read[0].as_str()?,
            names(&read[1]).as_deref().unwrap_or("?")
        );
        let output = &read[2];
        let array = output[1] == true;
        let result = match output[0].as_str() {
            Some(kind @ ("boolean" | "string" | "integer" | "number" | "null")) => {
                Some(kind.to_owned())
            }
            _ => names(&output[0]).map(|keys| if array { format!("{{ {keys} }}") } else { keys }),
        };
        if let Some(label) = result.filter(|value| !value.is_empty()) {
            line.push_str(" -> ");
            line.push_str(&label);
            if array {
                line.push_str("[]");
            }
        }
        units += serde_json::to_string(&line).ok()?.encode_utf16().count() + 1;
        if units > 4096 {
            return None;
        }
        lines.push(line);
    }
    serde_json::to_string(&lines).ok()
}
