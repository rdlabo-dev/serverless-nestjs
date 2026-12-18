use crate::schema::Schema;
use serde::{Deserialize, Serialize};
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
pub use crate::engine::Kind;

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
    #[serde(default, deserialize_with = "supplied")]
    fields: Option<BTreeMap<String, String>>,
    #[serde(default, deserialize_with = "supplied")]
    parameters: Option<Value>,
    #[serde(default, deserialize_with = "supplied")]
    capabilities: Option<Capabilities>,
    #[serde(default, deserialize_with = "supplied")]
    contract_version: Option<String>,
    #[serde(default, deserialize_with = "supplied")]
    normalized_parameters: Option<Value>,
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
    normalized_parameters: Option<Schema>,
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
            None if preview || def.normalized_parameters.is_some() => {
                return Err("missing contract version");
            }
            _ => {}
        }
        fn closed(schema: Value) -> Result<Schema, &'static str> {
            match Schema::parse(&schema) {
                Some(object @ Schema::Object(_)) => Ok(object),
                _ => Err("expected closed parameters"),
            }
        }
        let parameters = match (def.fields, def.parameters) {
            // Retain the compact catalog used by the original scalar replays.
            (Some(fields), None) => {
                let mut properties = BTreeMap::new();
                for (key, ty) in fields {
                    properties.insert(key, (true, Schema::scalar(&ty).ok_or("invalid field")?));
                }
                Schema::Object(properties)
            }
            (None, Some(schema)) => closed(schema)?,
            _ => return Err("expected one schema"),
        };
        Ok(Self {
            name: def.name,
            kind: def.kind,
            preview,
            contract_version: def.contract_version,
            normalized_parameters: def.normalized_parameters.map(closed).transpose()?,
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

    pub fn needs_normalization(&self) -> bool {
        self.normalized_parameters.is_some()
    }

    pub fn accepts_normalized(&self, args: &Value) -> bool {
        self.normalized_parameters
            .as_ref()
            .unwrap_or(&self.parameters)
            .accepts(args)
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

    // A batch is either a single call or two reads. Retain its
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn catalog_accepts_proposals_and_versioned_actions() {
        for kind in ["proposal", "read", "action"] {
            let def = json!({"name":"stock","kind":kind,"description":"Check stock","fields":{},
                "capabilities":{"approval":kind == "action"}});
            let tool = from_value::<Tool>(def).unwrap();
            assert_eq!(tool.kind == Kind::Proposal, kind == "proposal");
            assert!(!tool.preview);
        }
        let action = json!({"name":"reserve","kind":"action","fields":{"sku":"string"},
            "capabilities":{"approval":true,"preview":true},"contractVersion":"v1",
            "normalizedParameters":{"type":"object","additionalProperties":false,
              "properties":{"id":{"type":"integer"}},"required":["id"]}});
        let tool = from_value::<Tool>(action).unwrap();
        assert!(tool.preview && tool.needs_normalization());
        assert_eq!(tool.contract_version.as_deref(), Some("v1"));
        let input = json!({"sku":"red"});
        let output = json!({"id":7});
        assert!(tool.accepts(&input) && !tool.accepts_normalized(&input));
        assert!(!tool.accepts(&output) && tool.accepts_normalized(&output));
        assert!(!tool.accepts_normalized(&json!({"id":7,"extra":true})));
    }

    #[test]
    fn omitted_capabilities_and_output_schema_keep_the_input_contract() {
        for kind in ["action", "read", "proposal"] {
            let tool =
                from_value::<Tool>(json!({"name":"x","kind":kind,"fields":{"sku":"string"}}))
                    .unwrap();
            assert!(!tool.preview && !tool.needs_normalization());
            assert!(tool.contract_version.is_none());
            assert!(tool.accepts_normalized(&json!({"sku":"red"})));
            assert!(!tool.accepts_normalized(&json!({"sku":false})));
        }
    }

    #[test]
    fn normalized_schema_requires_a_version_and_closed_object() {
        let schema = json!({"type":"object","additionalProperties":false,"properties":{}});
        let mut def =
            json!({"name":"stock","kind":"read","fields":{},"normalizedParameters":schema});
        assert!(from_value::<Tool>(def.clone()).is_err());
        for version in [json!(""), json!("  "), json!(42), Value::Null] {
            def["contractVersion"] = version;
            assert!(from_value::<Tool>(def.clone()).is_err());
        }
        def["contractVersion"] = json!("v1");
        assert!(
            from_value::<Tool>(def.clone())
                .unwrap()
                .needs_normalization()
        );
        for invalid in [
            Value::Null,
            json!({"type":"integer"}),
            json!({"type":"object","properties":{}}),
            json!([schema]),
        ] {
            def["normalizedParameters"] = invalid;
            assert!(from_value::<Tool>(def.clone()).is_err());
        }
    }

    #[test]
    fn catalog_rejects_ambiguous_shapes_and_inconsistent_capabilities() {
        assert!(from_value::<Tool>(json!(["x", "read", {}])).is_err());
        assert!(serde_json::from_str::<Tool>(r#"["x","read","description",{}]"#).is_err());
        let def = json!({"name":"stock","kind":"read","fields":{}});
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
    use super::Access;
    use crate::tool::Tool;
    use serde_json::json;

    #[test]
    fn stopped_turn_cannot_offer_replies_or_operations() {
        let tools: Vec<Tool> = serde_json::from_value(json!([
            {"name":"read","kind":"read","fields":{}},
            {"name":"write","kind":"action","fields":{}},
            {"name":"draft","kind":"proposal","fields":{}},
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
