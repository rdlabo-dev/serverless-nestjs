// Stable dispatch indices let bindings retain native argument order and keep
// the audit log intact while projecting only current facts into model input.
use super::{Call, engine, evidence::compact};
use serde_json::{Value, json};

struct Snapshot {
    page: Option<(Call, bool, bool)>,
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
                (
                    key,
                    result["restarted"] == true,
                    cursor
                        .as_ref()
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.is_empty()),
                )
            });
            // Host JSON number spellings differ. Native replay without a
            // transport uses its own serialization as the reference.
            let bytes = sizes.map_or_else(|| result.to_string().len(), |v| v[index]);
            self.rows.push(Snapshot {
                page,
                bytes,
                reduced: compact(result, bytes),
            });
        }
        Ok(())
    }

    // Match Core's structured output budget. The notice and framing do not
    // count against it. Compression affects generation only, not review.
    // Each visible dispatch index maps to its replacement, or null to keep
    // the original host value. Hidden pages are absent from both plans.
    fn project(&self) -> (Value, bool) {
        let mut remaining = engine::OUTPUT_BYTES;
        let mut replaced = Vec::new();
        let mut review = serde_json::Map::new();
        let mut generation = serde_json::Map::new();
        let mut shrunk = false;
        for (i, row) in self.rows.iter().enumerate().rev() {
            if let Some((key, restarted, cursor)) = &row.page
                && !engine::visible_page(&mut replaced, key, *restarted, *cursor)
            {
                continue;
            }
            let replacement =
                if let Some(left) = engine::output_remaining(remaining, row.bytes as u64) {
                    remaining = left;
                    Value::Null
                } else {
                    json!({"completed":true,"outputOmitted":true,"originalBytes":row.bytes})
                };
            let reduced = (replacement.is_null() && i < self.compressed)
                .then_some(row.reduced.as_ref())
                .flatten();
            shrunk |= reduced.is_some();
            generation.insert(i.to_string(), reduced.unwrap_or(&replacement).clone());
            review.insert(i.to_string(), replacement);
        }
        (json!({"generation": generation,"review":review}), shrunk)
    }

    pub fn view(&self) -> Value {
        self.project().0
    }

    pub fn shrink(&mut self) -> bool {
        self.compressed = self.rows.len();
        self.project().1
    }
}
