use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Deserialize, PartialEq, Clone, Copy)]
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

#[derive(Deserialize, Serialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
pub struct Call {
    pub name: String,
    pub args: Value,
}

pub enum Scope {
    All,
    Reads,
    Lookup,
    Correct(String),
    Reply,
}

impl Scope {
    pub fn offered<'a>(&'a self, catalog: &'a [Tool]) -> impl Iterator<Item = &'a Tool> {
        catalog.iter().filter(|tool| match self {
            Self::All => true,
            Self::Reads | Self::Lookup => tool.kind == Kind::Read,
            Self::Correct(name) => tool.name == *name,
            Self::Reply => false,
        })
    }

    // Direct transports represent replies with terminal tools.
    pub fn replies(&self, correction: Option<&str>) -> (bool, Option<&str>) {
        match self {
            Self::Lookup => (false, None),
            Self::Correct(name) => (false, Some(name)),
            Self::Reply => (
                true,
                match correction {
                    Some("clarify") => Some("ask_user"),
                    Some("blocked") => Some("explain_blocker"),
                    _ => None,
                },
            ),
            _ => (true, None),
        }
    }

    // A batch is either a single action or one or two reads. Retain its
    // validated kind through review so approval never needs a second lookup.
    pub fn validate(&self, catalog: &[Tool], calls: &[Call]) -> Result<Kind, &'static str> {
        let check = |call: &Call| {
            let tool = self
                .offered(catalog)
                .find(|tool| tool.name == call.name)
                .ok_or("unavailable tool")?;
            if calls.len() > 1 && tool.kind != Kind::Read {
                return Err("invalid batch");
            }
            if !tool.accepts(&call.args) {
                return Err("invalid arguments");
            }
            Ok(tool.kind)
        };
        match calls {
            [one] => check(one),
            [first, second] if first != second => {
                check(first)?;
                check(second)
            }
            _ => Err("invalid batch"),
        }
    }
}
