use serde_json::Value;

// Only host-serialized, protected catalogs. The host verifies the credential
// and loads current membership on every request, including after a listing.
fn ids(value: &Value) -> Option<Vec<&str>> {
    value
        .as_array()?
        .iter()
        .map(|entry| entry.as_str().filter(|s| !s.is_empty() && s.trim() == *s))
        .collect()
}

fn select(input: &str) -> Option<Vec<String>> {
    let access: Value = serde_json::from_str(input).ok()?;
    if access.as_object()?.len() != 3 {
        return None;
    }
    let scopes = ids(&access["scopes"])?;
    let current = ids(&access["current"])?;
    let mut names = Vec::new();
    let mut visible = Vec::new();
    for tool in access["catalog"].as_array()? {
        let name = tool["name"].as_str()?;
        let required = ids(&tool["permissions"])?;
        if tool.as_object()?.len() != 2
            || name.is_empty()
            || names.contains(&name)
            || required.is_empty()
        {
            return None;
        }
        names.push(name);
        if required
            .iter()
            .all(|p| scopes.contains(p) && current.contains(p))
        {
            visible.push(name.to_owned());
        }
    }
    Some(visible)
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
#[cfg_attr(not(target_arch = "wasm32"), pyo3::pyfunction)]
pub fn visible_tools(input: &str) -> String {
    serde_json::to_string(&select(input).unwrap_or_default()).unwrap()
}
