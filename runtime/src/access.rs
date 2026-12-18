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

// Compare only verified scope sets and Unix milliseconds. Credential versions,
// principal identity, revocation checks and token issuance stay with the host.
fn delegation(input: &str) -> Option<bool> {
    let data: Value = serde_json::from_str(input).ok()?;
    if data.as_object()?.len() != 8 {
        return None;
    }
    let requested = ids(&data["requested"])?;
    let required = ids(&data["required"])?;
    let grant = crate::grant::Grant {
        scopes: ids(&data["scopes"])?,
        current: ids(&data["current"])?,
    };
    Some(grant.can_delegate(
        &ids(&data["active"])?,
        &requested,
        &required,
        "tokens.issue",
        data["now"].as_u64()?,
        data["expiresAt"].as_u64()?,
        data["parentExpiresAt"].as_u64()?,
    ))
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
#[cfg_attr(all(not(target_arch = "wasm32"), feature = "python"), pyo3::pyfunction)]
pub fn can_delegate(input: &str) -> bool {
    delegation(input).unwrap_or(false)
}
