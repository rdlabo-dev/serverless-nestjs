// Stable dispatch indices let bindings retain native argument order and keep
// the audit log intact while projecting only current facts into model input.
use super::{evidence::compact, Call};
use serde_json::{json, Value};

struct Snapshot {
    page: Option<Call>,
    hidden: bool,
    bytes: usize,
    reduced: Option<Value>,
}

#[derive(Default)]
pub struct Snapshots {
    rows: Vec<Snapshot>,
    compressed: usize,
}

impl Snapshots {
    pub fn append(
        &mut self,
        calls: &[Call],
        results: &Value,
        sizes: Option<&[usize]>,
    ) -> Result<(), &'static str> {
        if sizes.is_some_and(|values| values.len() != calls.len() || values.contains(&0)) {
            return Err("invalid read measurements");
        }
        for (index, call) in calls.iter().enumerate() {
            let result = &results[index];
            let page = (result["text"].is_string()
                && result["restarted"].is_boolean()
                && result
                    .get("nextCursor")
                    .is_some_and(|v| v.is_null() || v.is_string()))
            .then(|| {
                let mut key = call.clone();
                let cursor = key.args.as_object_mut().unwrap().remove("cursor");
                if result["restarted"] == true
                    && cursor
                        .as_ref()
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.is_empty())
                {
                    for row in &mut self.rows {
                        if row.page.as_ref() == Some(&key) {
                            row.hidden = true;
                        }
                    }
                }
                key
            });
            // Host JSON number spellings differ. Native replay without a
            // transport uses its own serialization as the reference.
            let bytes = sizes.map_or_else(|| result.to_string().len(), |v| v[index]);
            self.rows.push(Snapshot {
                page,
                hidden: false,
                bytes,
                reduced: compact(result, bytes),
            });
        }
        Ok(())
    }

    // Match Core's structured output budget. The notice and framing do not
    // count against it. Compression affects generation only, not review.
    pub fn view(&self) -> Value {
        let mut remaining = 16384;
        let mut hidden = vec![];
        let mut omitted = serde_json::Map::new();
        let mut reduced = serde_json::Map::new();
        for (i, row) in self.rows.iter().enumerate().rev() {
            if row.hidden {
                hidden.push(i);
            } else if row.bytes > remaining {
                omitted.insert(
                    i.to_string(),
                    json!({"completed":true,"outputOmitted":true,"originalBytes":row.bytes}),
                );
            } else {
                remaining -= row.bytes;
                if i < self.compressed {
                    if let Some(summary) = &row.reduced {
                        reduced.insert(i.to_string(), summary.clone());
                    }
                }
            }
        }
        json!({"hidden":hidden,"omitted":omitted,"reduced":reduced})
    }

    pub fn shrink(&mut self) -> bool {
        self.compressed = self.rows.len();
        self.view()["reduced"]
            .as_object()
            .is_some_and(|m| !m.is_empty())
    }
}
