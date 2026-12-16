// Compile the portable part of a closed JSON Schema once per catalog.
// Formats and Standard Schema transforms remain host checks.
use serde_json::Value;
use std::collections::BTreeMap;

pub enum Schema {
    String,
    Boolean,
    Integer,
    Null,
    Choices(Vec<Value>),
    Bounded(Box<Schema>, i64, i64),
    Nullable(Box<Schema>),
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

    pub fn parse(node: &Value) -> Option<Self> {
        let fields = node.as_object()?;
        if fields.keys().any(|k| {
            matches!(
                k.as_str(),
                "$ref" | "oneOf" | "allOf" | "not" | "prefixItems" | "patternProperties"
            )
        }) {
            return None;
        }
        let shape = if let Some(any) = fields.get("anyOf") {
            // Sibling constraints would also apply to the non-null branch.
            // Require the binding to put those constraints on that branch.
            if fields.keys().any(|key| {
                !matches!(
                    key.as_str(),
                    "anyOf" | "enum" | "const" | "description" | "title" | "default" | "examples"
                )
            }) {
                return None;
            }
            let [a, b] = any.as_array()?.as_slice() else {
                return None;
            };
            match (Self::parse(a)?, Self::parse(b)?) {
                (Self::Null, other) | (other, Self::Null) => Self::Nullable(Box::new(other)),
                _ => return None,
            }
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
            Self::Nullable(Box::new(Self::typed(other.as_str()?, node)?))
        } else {
            Self::typed(node["type"].as_str()?, node)?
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

    fn typed(name: &str, node: &Value) -> Option<Self> {
        let shape = match name {
            "array" => Some(Self::Array(Box::new(Self::parse(&node["items"])?))),
            "object" if node["additionalProperties"] == false => {
                let mut fields = BTreeMap::new();
                for (key, child) in node["properties"].as_object()? {
                    fields.insert(key.clone(), (false, Self::parse(child)?));
                }
                if let Some(required) = node.get("required") {
                    for key in required.as_array()? {
                        fields.get_mut(key.as_str()?)?.0 = true;
                    }
                }
                Some(Self::Object(fields))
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

    pub fn accepts(&self, value: &Value) -> bool {
        match self {
            Self::String => value.is_string(),
            Self::Boolean => value.is_boolean(),
            Self::Integer => value.as_i64().is_some_and(|n| n.unsigned_abs() < (1 << 53)),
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
            Self::Nullable(inner) => value.is_null() || inner.accepts(value),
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
