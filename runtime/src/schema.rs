// Compile the portable part of a closed JSON Schema once per catalog.
// Hosts must keep custom validators outside the portable schema.
use serde_json::Value;
use std::collections::BTreeMap;

pub enum Schema {
    String,
    Boolean,
    Integer,
    Number,
    Map(Box<Schema>),
    Null,
    Choices(Vec<Value>),
    Bounded(Box<Schema>, i64, i64),
    AnyOf(Vec<Schema>),
    Array(Box<Schema>),
    Object(BTreeMap<String, (bool, Schema)>),
}

impl Schema {
    pub fn scalar(name: &str) -> Option<Self> {
        match name {
            "string" => Some(Self::String),
            "integer" => Some(Self::Integer),
            "boolean" => Some(Self::Boolean),
            "null" => Some(Self::Null),
            _ => None,
        }
    }

    // A typo or a new assertion must not silently weaken validation on
    // another host. Only annotations and scalar choices apply to all shapes.
    fn supported(node: &Value, keys: &[&str]) -> bool {
        const COMMON: &[&str] = &[
            "$schema",
            "$comment",
            "description",
            "title",
            "default",
            "examples",
            "enum",
            "const",
        ];
        node.as_object().is_some_and(|fields| {
            fields
                .keys()
                .all(|key| COMMON.contains(&key.as_str()) || keys.contains(&key.as_str()))
        })
    }

    pub fn parse(node: &Value) -> Option<Self> {
        Self::compile(node, false)
    }

    // Read results can carry measurements and keyed collections. Tool
    // arguments still require closed objects and safe integer numbers.
    pub fn compile(node: &Value, output: bool) -> Option<Self> {
        let fields = node.as_object()?;
        let shape = if let Some(any) = fields.get("anyOf") {
            // Every branch must compile. Sibling constraints would apply to every branch.
            if !Self::supported(node, &["anyOf"]) {
                return None;
            }
            let branches = any.as_array()?;
            if branches.is_empty() {
                return None;
            }
            Self::AnyOf(
                branches
                    .iter()
                    .map(|branch| Self::compile(branch, output))
                    .collect::<Option<_>>()?,
            )
        } else if let Some(types) = node["type"].as_array() {
            let [a, b] = types.as_slice() else {
                return None;
            };
            let other = if a == "null" {
                b
            } else if b == "null" {
                a
            } else {
                return None;
            };
            Self::AnyOf(vec![
                Self::Null,
                Self::typed(other.as_str()?, node, output)?,
            ])
        } else {
            Self::typed(node["type"].as_str()?, node, output)?
        };
        let choices = match (fields.get("enum"), fields.get("const")) {
            (None, None) => return Some(shape),
            (Some(values), None) => values.as_array()?.clone(),
            (None, Some(value)) => vec![value.clone()],
            _ => return None,
        };
        (!choices.is_empty()
            && choices
                .iter()
                .all(|v| !v.is_array() && !v.is_object() && shape.accepts(v)))
        .then_some(Self::Choices(choices))
    }

    fn typed(name: &str, node: &Value, output: bool) -> Option<Self> {
        let keys: &[&str] = match name {
            "object" => &["type", "properties", "required", "additionalProperties"],
            "array" => &["type", "items", "minItems", "maxItems"],
            "string" => &["type", "minLength", "maxLength"],
            "integer" => &[
                "type",
                "minimum",
                "maximum",
                "exclusiveMinimum",
                "exclusiveMaximum",
            ],
            _ => &["type"],
        };
        if !Self::supported(node, keys) {
            return None;
        }
        let shape = match name {
            "array" => Some(Self::Array(Box::new(Self::compile(
                &node["items"],
                output,
            )?))),
            "object" if node["additionalProperties"] == false => {
                let mut fields = BTreeMap::new();
                for (key, child) in node["properties"].as_object()? {
                    fields.insert(key.clone(), (false, Self::compile(child, output)?));
                }
                if let Some(required) = node.get("required") {
                    for key in required.as_array()? {
                        fields.get_mut(key.as_str()?)?.0 = true;
                    }
                }
                Some(Self::Object(fields))
            }
            "number" if output => Some(Self::Number),
            "object"
                if output && node.get("properties").is_none() && node.get("required").is_none() =>
            {
                Some(Self::Map(Box::new(Self::compile(
                    &node["additionalProperties"],
                    true,
                )?)))
            }
            _ => Self::scalar(name),
        }?;
        let (lower, upper) = match name {
            "integer" => ("minimum", "maximum"),
            "array" => ("minItems", "maxItems"),
            "string" => ("minLength", "maxLength"),
            _ => return Some(shape),
        };
        let mut min = if name == "integer" { i64::MIN } else { 0 };
        let mut max = i64::MAX;
        if let Some(n) = node.get(lower) {
            min = n.as_i64()?;
        }
        if let Some(n) = node.get(upper) {
            max = n.as_i64()?;
        }
        if name == "integer" {
            if let Some(n) = node.get("exclusiveMinimum") {
                min = min.max(n.as_i64()?.checked_add(1)?);
            }
            if let Some(n) = node.get("exclusiveMaximum") {
                max = max.min(n.as_i64()?.checked_sub(1)?);
            }
        }
        (min <= max && (name == "integer" || min >= 0))
            .then(|| Self::Bounded(Box::new(shape), min, max))
    }

    // A scalar mismatch can be retried. Dropping an unknown field can change the target.
    pub fn undeclared(&self, value: &Value) -> bool {
        fn contains_fields(value: &Value) -> bool {
            match value {
                Value::Object(fields) => !fields.is_empty(),
                Value::Array(items) => items.iter().any(contains_fields),
                _ => false,
            }
        }

        match (self, value) {
            (Self::Object(fields), Value::Object(args)) => args.iter().any(|(key, item)| {
                fields
                    .get(key)
                    .is_none_or(|(_, field)| field.undeclared(item))
            }),
            (Self::Array(item), Value::Array(items)) => items.iter().any(|v| item.undeclared(v)),
            (Self::Bounded(inner, ..), _) => inner.undeclared(value),
            (Self::AnyOf(branches), _) => branches.iter().all(|branch| branch.undeclared(value)),
            _ => contains_fields(value),
        }
    }

    pub fn accepts(&self, value: &Value) -> bool {
        match self {
            Self::String => value.is_string(),
            Self::Boolean => value.is_boolean(),
            Self::Integer => value.as_i64().is_some_and(|n| n.unsigned_abs() < (1 << 53)),
            Self::Number => value.is_f64() || Self::Integer.accepts(value),
            Self::Map(item) => value
                .as_object()
                .is_some_and(|map| map.values().all(|v| item.accepts(v))),
            Self::Null => value.is_null(),
            Self::Bounded(inner, min, max) => {
                inner.accepts(value)
                    && match value {
                        Value::String(s) => (*min..=*max).contains(&(s.chars().count() as i64)),
                        Value::Array(a) => (*min..=*max).contains(&(a.len() as i64)),
                        _ => value.as_i64().is_some_and(|n| (*min..=*max).contains(&n)),
                    }
            }
            Self::Choices(values) => values.contains(value),
            Self::AnyOf(branches) => branches.iter().any(|branch| branch.accepts(value)),
            Self::Array(item) => value
                .as_array()
                .is_some_and(|a| a.iter().all(|v| item.accepts(v))),
            Self::Object(fields) => value.as_object().is_some_and(|args| {
                args.keys().all(|key| fields.contains_key(key))
                    && fields.iter().all(|(key, (required, field))| {
                        args.get(key).map_or(!required, |v| field.accepts(v))
                    })
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Schema;
    use serde_json::json;

    #[test]
    fn keyed_measurements_are_output_only() {
        let node = json!({"type":"object","additionalProperties":{"type":"number"}});
        assert!(Schema::parse(&node).is_none());
        assert!(Schema::parse(&node["additionalProperties"]).is_none());
        let shape = Schema::compile(&node, true).unwrap();
        assert!(shape.accepts(&json!({"red":1.5,"white":2})));
        assert!(!shape.accepts(&json!({"red":true})));
    }

    #[test]
    fn field_ownership_survives_malformed_containers_and_nullable_unions() {
        let schema = Schema::parse(&json!({"anyOf":[
            {"type":"null"},
            {"type":"object","properties":{"guests":{"type":"integer"}},"additionalProperties":false},
            {"type":"object","properties":{"name":{"type":"string"}},"additionalProperties":false}
        ]})).unwrap();
        assert!(!schema.undeclared(&json!({"guests":"3"})));
        assert!(schema.undeclared(&json!({"guests":{"booking":"B"}})));
        assert!(schema.undeclared(&json!([[{"booking":"B"}]])));
        assert!(schema.undeclared(&json!({"guests":3,"booking":"B"})));
    }

    #[test]
    fn any_of_requires_a_valid_schema_for_every_branch_and_one_match_per_value() {
        let schema = json!({"anyOf":[
            {"type":"string","minLength":2},
            {"type":"integer","minimum":1},
            {"type":"null"}
        ]});
        let compiled = Schema::parse(&schema).unwrap();
        for accepted in [json!("ok"), json!(1), json!(null)] {
            assert!(compiled.accepts(&accepted));
        }
        for rejected in [json!("x"), json!(0), json!(true)] {
            assert!(!compiled.accepts(&rejected));
        }
        assert!(Schema::parse(&json!({"anyOf":[]})).is_none());
        assert!(Schema::parse(&json!({"anyOf":[schema, {"type":"string","unknown":1}]})).is_none());
    }

    #[test]
    fn unsupported_constraints_fail_even_inside_nullable_and_nested_values() {
        for node in [
            json!({"type":"string","pattern":"^red$"}),
            json!({"type":["string","null"],"format":"date"}),
            json!({"type":"integer","multipleOf":2}),
            json!({"type":"integer","minumum":0}),
            json!({"type":"integer","maxLength":2}),
            json!({"type":"array","items":{"type":"string"},"uniqueItems":true}),
            json!({"type":"object","properties":{},"additionalProperties":false,"maxProperties":0}),
            json!({"type":"string","if":{"const":"red"},"then":{"const":"blue"}}),
            json!({"anyOf":[{"type":"string","pattern":"^x"},{"type":"null"}]}),
        ] {
            assert!(Schema::parse(&node).is_none(), "{node}");
            let nested = json!({"type":"object","additionalProperties":false,
                "properties":{"lines":{"type":"array","items":node}}});
            assert!(Schema::parse(&nested).is_none(), "{nested}");
        }
    }

    #[test]
    fn zod_annotations_and_property_names_are_not_constraints() {
        let schema = json!({"$schema":"https://json-schema.org/draft/2020-12/schema",
            "type":"object","properties":{"pattern":{"description":"Stock label",
            "anyOf":[{"type":"string","minLength":1},{"type":"null"}],"default":null}},
            "required":["pattern"],"additionalProperties":false});
        let compiled = Schema::parse(&schema).unwrap();
        assert!(compiled.accepts(&json!({"pattern":null})));
        assert!(!compiled.accepts(&json!({"pattern":""})));
    }
}
