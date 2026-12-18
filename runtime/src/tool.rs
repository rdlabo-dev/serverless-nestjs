use crate::engine::{Access, Kind};
use crate::protocol::Call;
use crate::schema::Schema;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
#[serde(remote = "Kind")]
enum KindDef {
    Read,
    Proposal,
    Action,
}

// Unlike Option<T> on its own, only omission selects the default. Explicit
// null must pass the same type or schema checks as any other supplied value.
fn supplied<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

// A flattened map forces JSON object syntax instead of serde's positional
// struct form. Reject any leftover keys when compiling the contract.
#[derive(Deserialize)]
struct Capabilities {
    approval: bool,
    #[serde(default)]
    preview: bool,
    #[serde(flatten)]
    unknown: BTreeMap<String, serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Definition {
    name: String,
    #[serde(with = "KindDef")]
    kind: Kind,
    #[serde(default, rename = "description")]
    _description: String,
    parameters: Value,
    #[serde(default, deserialize_with = "supplied")]
    capabilities: Option<Capabilities>,
    #[serde(default, deserialize_with = "supplied")]
    contract_version: Option<String>,
    #[serde(flatten)]
    unknown: BTreeMap<String, serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(try_from = "Definition")]
pub struct Tool {
    pub name: String,
    pub kind: Kind,
    pub preview: bool,
    pub contract_version: Option<String>,
    parameters: Schema,
}

impl TryFrom<Definition> for Tool {
    type Error = &'static str;

    fn try_from(def: Definition) -> Result<Self, Self::Error> {
        if !def.unknown.is_empty() {
            return Err("unknown tool field");
        }
        let action = def.kind == Kind::Action;
        let preview = match def.capabilities {
            None => false, // Legacy actions still require approval via their kind.
            Some(caps)
                if caps.unknown.is_empty()
                    && caps.approval == action
                    && (!caps.preview || action) =>
            {
                caps.preview
            }
            Some(_) => return Err("invalid capabilities"),
        };
        match &def.contract_version {
            Some(version) if version.trim().is_empty() => return Err("empty contract version"),
            None if preview => {
                return Err("missing contract version");
            }
            _ => {}
        }
        let Some(parameters @ Schema::Object(_)) = Schema::parse(&def.parameters) else {
            return Err("expected closed parameters");
        };
        Ok(Self {
            name: def.name,
            kind: def.kind,
            preview,
            contract_version: def.contract_version,
            parameters,
        })
    }
}

impl Tool {
    pub fn accepts(&self, args: &Value) -> bool {
        self.parameters.accepts(args)
    }

    pub fn needs_clarification(&self, args: &Value) -> bool {
        self.kind != Kind::Read && self.parameters.undeclared(args)
    }
}

impl Access {
    pub fn offered<'a>(
        &'a self,
        catalog: &'a [Tool],
        required: Option<&'a str>,
    ) -> impl Iterator<Item = &'a Tool> {
        let selection = self.selection();
        catalog.iter().filter(move |tool| {
            selection.all
                || (selection.reads && tool.kind == Kind::Read)
                || (selection.named && required == Some(tool.name.as_str()))
        })
    }

    // Direct transports represent replies with terminal tools.
    pub fn replies(self, required: Option<&str>) -> (bool, Option<&str>) {
        let selection = self.selection();
        (selection.replies, required.filter(|_| selection.named))
    }

    // A batch is either a single call or a group of reads. Retain its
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
        let (first, rest) = calls.split_first().ok_or("invalid batch")?;
        let mut kind = check(first)?;
        for call in rest {
            kind = kind.and(check(call)?);
        }
        Ok(kind)
    }
}

#[cfg(test)]
pub(crate) fn parameters(fields: &[(&str, &str)]) -> Value {
    let properties: BTreeMap<_, _> = fields
        .iter()
        .map(|(name, ty)| (*name, serde_json::json!({"type":ty})))
        .collect();
    serde_json::json!({"type":"object","properties":properties,"required":properties.keys().collect::<Vec<_>>(),"additionalProperties":false})
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn catalog_accepts_proposals_and_versioned_actions() {
        for kind in ["proposal", "read", "action"] {
            let def = json!({"name":"stock","kind":kind,"description":"Check stock","parameters":parameters(&[]),
                "capabilities":{"approval":kind == "action"}});
            let tool = from_value::<Tool>(def).unwrap();
            assert_eq!(tool.kind == Kind::Proposal, kind == "proposal");
            assert!(!tool.preview);
        }
        let action = json!({"name":"reserve","kind":"action",
            "parameters":parameters(&[("sku","string")]),
            "capabilities":{"approval":true,"preview":true},"contractVersion":"v1"});
        let tool = from_value::<Tool>(action).unwrap();
        assert!(tool.preview);
        assert_eq!(tool.contract_version.as_deref(), Some("v1"));
        assert!(tool.accepts(&json!({"sku":"red"})));
        assert!(!tool.accepts(&json!({"sku":false})));
        assert!(!tool.accepts(&json!({"sku":"red","extra":true})));
    }

    #[test]
    fn catalog_requires_one_closed_input_schema() {
        let mut def = json!({"name":"stock","kind":"read"});
        assert!(from_value::<Tool>(def.clone()).is_err());
        for invalid in [
            json!({"type":"integer"}),
            json!({"type":"object","properties":{}}),
            json!([parameters(&[])]),
        ] {
            def["parameters"] = invalid;
            assert!(from_value::<Tool>(def.clone()).is_err());
        }
        def["parameters"] = parameters(&[]);
        for version in [json!(""), json!("  "), json!(42), Value::Null] {
            def["contractVersion"] = version;
            assert!(from_value::<Tool>(def.clone()).is_err());
        }
    }

    #[test]
    fn catalog_rejects_ambiguous_shapes_and_inconsistent_capabilities() {
        assert!(from_value::<Tool>(json!(["x", "read", {}])).is_err());
        assert!(serde_json::from_str::<Tool>(r#"["x","read","description",{}]"#).is_err());
        let def = json!({"name":"stock","kind":"read","parameters":parameters(&[])});
        for key in [
            "fields",
            "parameters",
            "capabilities",
            "contractVersion",
            "normalizedParameters",
            "description",
            "unknown",
        ] {
            let mut invalid = def.clone();
            invalid[key] = Value::Null;
            assert!(from_value::<Tool>(invalid).is_err(), "{key}");
        }
        for kind in ["proposal", "read", "action"] {
            let approval = kind == "action";
            for caps in [
                json!({}),
                json!([approval]),
                json!([approval, false]),
                json!({"approval":!approval}),
                json!({"approval":approval,"unknown":false}),
                json!({"approval":approval,"preview":null}),
                json!({"approval":approval,"preview":true}),
            ] {
                let mut invalid = def.clone();
                invalid["kind"] = json!(kind);
                invalid["capabilities"] = caps;
                if !approval {
                    invalid["contractVersion"] = json!("v1");
                }
                assert!(from_value::<Tool>(invalid.clone()).is_err(), "{invalid}");
            }
        }
    }
}

#[cfg(test)]
mod selection_tests {
    use super::{Access, parameters};
    use crate::tool::Tool;
    use serde_json::json;

    #[test]
    fn stopped_turn_cannot_offer_replies_or_operations() {
        let tools: Vec<Tool> = serde_json::from_value(json!([
            {"name":"read","kind":"read","parameters":parameters(&[])},
            {"name":"write","kind":"action","parameters":parameters(&[])},
            {"name":"draft","kind":"proposal","parameters":parameters(&[])},
        ]))
        .unwrap();
        assert_eq!(Access::Stop.replies(Some("read")), (false, None));
        for (scope, expected) in [
            (Access::All, vec!["read", "write", "draft"]),
            (Access::Reads, vec!["read"]),
            (Access::Draft, vec![]),
            (Access::Lookup, vec!["read"]),
            (Access::Required, vec!["draft"]),
            (Access::Answer, vec![]),
            (Access::Stop, vec![]),
        ] {
            let actual: Vec<_> = scope
                .offered(&tools, Some("draft"))
                .map(|t| t.name.as_str())
                .collect();
            assert_eq!(actual, expected, "{scope:?}");
        }
    }
}
