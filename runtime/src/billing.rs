use bigdecimal::BigDecimal;
use serde_json::Value;

// Match Core's decimal spelling of finite provider numbers. Never parse an
// arbitrary gateway exponent directly into an unbounded decimal.
pub fn decimal(value: &Value) -> Option<BigDecimal> {
    let n = value.as_f64().filter(|n| *n >= 0.0)?;
    serde_json::to_string(&n).ok()?.parse().ok()
}

// Match Core's safe integers, including integral JSON numbers such as 4.0.
pub fn count(value: &Value) -> Option<u64> {
    crate::limits::count(value.as_f64()?)
}

pub fn price(
    charge: &Value,
    fallback: &Value,
    input: Option<u64>,
    output: Option<u64>,
) -> Option<BigDecimal> {
    let reported = &charge["cost"];
    let parsed = reported
        .as_str()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    if let Some(cost) = decimal(parsed.as_ref().unwrap_or(reported)) {
        return Some(cost);
    }
    let (input, output) = (input?, output?);
    let cached = count(&charge["cachedInputTokens"])
        .filter(|n| *n <= input)
        .unwrap_or(0);
    let rate = charge.get("rate").unwrap_or(fallback);
    let normal = decimal(&rate["input"])?;
    let hit = decimal(rate.get("cachedInput").unwrap_or(&rate["input"]))?;
    let amount = normal * (input - cached) + hit * cached + decimal(&rate["output"])? * output;
    Some(amount * BigDecimal::new(1.into(), 6))
}

// Accept persisted non-negative decimals only. A snapshot cannot supply
// arbitrary exponents or materialize an unbounded integer.
pub fn balance(value: &str, max_bytes: usize) -> Result<BigDecimal, &'static str> {
    if value.len() > max_bytes || !value.bytes().all(|c| c.is_ascii_digit() || c == b'.') {
        return Err("invalid balance");
    }
    value.parse().map_err(|_| "invalid balance")
}

pub fn within(total: &BigDecimal, limit: &BigDecimal, unknown: bool) -> bool {
    !unknown && total <= limit
}
