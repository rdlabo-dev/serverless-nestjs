use crate::schema::Schema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
#[serde(remote = "Kind")]
enum KindDef {
    Read,
    Action,
}
pub use crate::engine::Kind;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Definition {
    name: String,
    #[serde(with = "KindDef")]
    kind: Kind,
    fields: Option<BTreeMap<String, String>>,
    parameters: Option<Value>,
}

#[derive(Deserialize)]
#[serde(try_from = "Definition")]
pub struct Tool {
    pub name: String,
    pub kind: Kind,
    parameters: Schema,
}

impl TryFrom<Definition> for Tool {
    type Error = &'static str;

    fn try_from(def: Definition) -> Result<Self, Self::Error> {
        let parameters = match (def.fields, def.parameters) {
            // Retain the compact catalog used by the original scalar replays.
            (Some(fields), None) => {
                let mut properties = BTreeMap::new();
                for (key, ty) in fields {
                    properties.insert(key, (true, Schema::scalar(&ty).ok_or("invalid field")?));
                }
                Schema::Object(properties)
            }
            (None, Some(schema)) => Schema::parse(&schema).ok_or("unsupported schema")?,
            _ => return Err("expected one schema"),
        };
        if !matches!(parameters, Schema::Object(_)) {
            return Err("expected closed parameters");
        }
        Ok(Self {
            name: def.name,
            kind: def.kind,
            parameters,
        })
    }
}

impl Tool {
    pub fn accepts(&self, args: &Value) -> bool {
        self.parameters.accepts(args)
    }
}

#[derive(Deserialize, Serialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
pub struct Call {
    pub name: String,
    pub args: Value,
}

use crate::engine::Access;

impl Access {
    pub fn offered<'a>(
        &'a self,
        catalog: &'a [Tool],
        required: Option<&'a str>,
    ) -> impl Iterator<Item = &'a Tool> {
        catalog.iter().filter(move |tool| match self {
            Self::All => true,
            Self::Reads | Self::Lookup => tool.kind == Kind::Read,
            Self::Required => required == Some(tool.name.as_str()),
            Self::Answer | Self::Stop => false,
        })
    }

    // Direct transports represent replies with terminal tools.
    pub fn replies(self, required: Option<&str>) -> (bool, Option<&str>) {
        (
            !self.requires_tool(),
            if self == Self::Required {
                required
            } else {
                None
            },
        )
    }

    // A batch is either a single action or one or two reads. Retain its
    // validated kind through review so approval never needs a second lookup.
    // An unavailable capability closes the turn. An argument mismatch can
    // be corrected, but invalidates every call in the same batch.
    pub fn validate(
        &self,
        catalog: &[Tool],
        required: Option<&str>,
        calls: &[Call],
    ) -> Result<Option<Kind>, &'static str> {
        let check = |call: &Call| {
            let tool = self
                .offered(catalog, required)
                .find(|tool| tool.name == call.name)
                .ok_or("unavailable tool")?;
            Ok(tool.accepts(&call.args).then_some(tool.kind))
        };
        match calls {
            [one] => check(one),
            [first, second] => Ok(check(first)?.and(check(second)?)),
            _ => Err("invalid batch"),
        }
    }
}
