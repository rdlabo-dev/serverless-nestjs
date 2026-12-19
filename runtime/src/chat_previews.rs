// Bindings choose which actions support consultation. Only names and public
// descriptions cross this boundary, never functions, arguments or revisions.
use serde_json::{Value, json};

fn append(description: &str, hint: &str) -> String {
    if description.is_empty() {
        return hint.to_owned();
    }
    if hint.is_empty() {
        return description.to_owned();
    }
    let period = if description.ends_with(['.', '!', '?', '。', '！', '？']) {
        ""
    } else {
        "."
    };
    format!("{description}{period} {hint}")
}

pub fn pairs(input: &str) -> Option<String> {
    let entries: Value = serde_json::from_str(input).ok()?;
    let mut names = serde_json::Map::new();
    let mut result = Vec::new();
    for entry in entries.as_array()? {
        let action = entry[0].as_str()?;
        if names.insert(action.to_owned(), Value::Null).is_some() {
            return serde_json::to_string(&action).ok();
        }
        let Some(description) = entry[1].as_str() else {
            continue;
        };
        let read: String = format!("preview_{action}").chars().take(64).collect();
        if names.insert(read.clone(), Value::Null).is_some() {
            return serde_json::to_string(&read).ok();
        }
        let preview = append("Preview only, without applying changes.", description);
        result.push(json!({
            "action": action, "read": read, "description": preview,
            "pairedRead": append(&preview, &format!("For explicit change requests, call {action} directly.")),
            "pairedAction": append(description, "Includes preview and required confirmation. No prior preview call is needed.")
        }));
    }
    serde_json::to_string(&result).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_names_and_hints_belong_to_the_pair() {
        let result = pairs(r#"[["book","予約。"],["another",null]]"#).unwrap();
        let pairs: serde_json::Value = serde_json::from_str(&result).unwrap();
        assert_eq!(pairs.as_array().unwrap().len(), 1);
        assert_eq!(pairs[0]["read"], "preview_book");
        assert!(
            pairs[0]["pairedAction"]
                .as_str()
                .unwrap()
                .starts_with("予約。 Includes")
        );
        assert!(!pairs[0]["description"].as_str().unwrap().contains("book"));
    }

    #[test]
    fn omitted_docstring_leaves_only_the_hint() {
        let result = pairs(r#"[["book",""]]"#).unwrap();
        let pairs: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(
            pairs[0]["description"],
            "Preview only, without applying changes."
        );
        assert!(
            pairs[0]["pairedAction"]
                .as_str()
                .unwrap()
                .starts_with("Includes")
        );
    }

    #[test]
    fn reject_collisions_in_either_order() {
        for input in [
            r#"[["book","Book"],["preview_book",null]]"#,
            r#"[["preview_book",null],["book","Book"]]"#,
        ] {
            assert_eq!(pairs(input).unwrap(), r#""preview_book""#);
        }
    }
}
