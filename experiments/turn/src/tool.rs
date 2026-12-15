use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Read,
    Action,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Field {
    String,
    Boolean,
    Integer,
}

// The probe supports closed objects with required scalar fields. Host-specific
// transforms and application validation must still run in the host.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tool {
    pub name: String,
    pub kind: Kind,
    fields: BTreeMap<String, Field>,
}

impl Tool {
    pub fn accepts(&self, args: &Value) -> bool {
        let Some(args) = args.as_object() else {
            return false;
        };
        args.len() == self.fields.len()
            && self.fields.iter().all(|(key, field)| {
                let Some(value) = args.get(key) else {
                    return false;
                };
                match field {
                    Field::String => value.is_string(),
                    Field::Boolean => value.is_boolean(),
                    Field::Integer => value.as_i64().is_some_and(|n| n.unsigned_abs() < (1 << 53)),
                }
            })
    }
}
