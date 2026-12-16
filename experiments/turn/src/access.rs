use serde_json::Value;

// Only host-serialized catalogs. The host verifies the credential and loads
// current membership and parent grants again on every request.
fn ids(value: &Value) -> Option<Vec<&str>> {
    value
        .as_array()?
        .iter()
        .map(|entry| {
            entry.as_str().filter(|s| {
                !s.is_empty()
                    && s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}') == *s
            })
        })
        .collect()
}

fn select(input: &str) -> Option<Vec<String>> {
    let access: Value = serde_json::from_str(input).ok()?;
    let keys = access.as_object()?.len();
    // A manual allow-list can select only unprotected tools. Never mix
    // named access with permissions, even if the two lists agree.
    let (allowed, scopes, current) = if let Some(names) = access.get("allowedTools") {
        if keys != 2 {
            return None;
        }
        (Some(ids(names)?), vec![], vec![])
    } else {
        let scopes = ids(&access["scopes"])?;
        let current = ids(&access["current"])?;
        if let Some(required) = access.get("required") {
            if keys != 4 || !ids(required)?.iter().all(|s| scopes.contains(s)) {
                return None;
            }
        } else if keys != 3 {
            return None;
        }
        (None, scopes, current)
    };
    let mut names = Vec::new();
    let mut visible = Vec::new();
    for tool in access["catalog"].as_array()? {
        let name = tool["name"].as_str()?;
        if name.trim().is_empty() || names.contains(&name) {
            return None;
        }
        names.push(name);
        let permitted = if let Some(allowed) = &allowed {
            if tool.as_object()?.len() != 1 {
                return None;
            }
            allowed.contains(&name)
        } else {
            let required = ids(&tool["permissions"])?;
            if tool.as_object()?.len() != 2 || required.is_empty() {
                return None;
            }
            required
                .iter()
                .all(|p| scopes.contains(p) && current.contains(p))
        };
        if permitted {
            visible.push(name.to_owned());
        }
    }
    Some(visible)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
#[cfg_attr(all(not(target_arch = "wasm32"), feature = "python"), pyo3::pyfunction)]
pub fn visible_tools(input: &str) -> String {
    serde_json::to_string(&select(input).unwrap_or_default()).unwrap()
}

// Compare only verified scope sets and Unix milliseconds. Credential versions,
// principal identity, revocation checks and token issuance stay with the host.
fn delegation(input: &str) -> Option<bool> {
    let data: Value = serde_json::from_str(input).ok()?;
    if data.as_object()?.len() != 8 {
        return None;
    }
    let requested = ids(&data["requested"])?;
    let required = ids(&data["required"])?;
    let grants = [
        ids(&data["scopes"])?,
        ids(&data["current"])?,
        ids(&data["active"])?,
    ];
    let now = data["now"].as_u64()?;
    let expires = data["expiresAt"].as_u64()?;
    let parent = data["parentExpiresAt"].as_u64()?;
    Some(
        now < expires
            && expires <= parent
            && parent < (1 << 53)
            && !requested.is_empty()
            && !requested.contains(&"tokens.issue")
            && required.iter().all(|p| requested.contains(p))
            && grants.iter().all(|grant| {
                grant.contains(&"tokens.issue") && requested.iter().all(|p| grant.contains(p))
            }),
    )
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
#[cfg_attr(all(not(target_arch = "wasm32"), feature = "python"), pyo3::pyfunction)]
pub fn can_delegate(input: &str) -> bool {
    delegation(input).unwrap_or(false)
}
