use bigdecimal::BigDecimal;
use serde_json::Value;

const MAX: u64 = (1 << 53) - 1;

pub struct Usage {
    pub tokens: Option<u64>,
    limit: Option<u64>,
    cost: Option<BigDecimal>,
}

impl Usage {
    pub fn new() -> Self {
        Self {
            tokens: Some(0),
            limit: None,
            cost: Some(BigDecimal::from(0)),
        }
    }

    pub fn limit(&mut self, limit: u64) -> Result<(), &'static str> {
        if limit > MAX {
            return Err("invalid token limit");
        }
        self.limit = Some(limit);
        Ok(())
    }

    pub fn add(&mut self, tokens: Option<u64>, charge: &Value) -> Result<(), &'static str> {
        self.tokens = match (self.tokens, tokens) {
            (_, Some(n)) if n > MAX => return Err("invalid token count"),
            (Some(total), Some(n)) if n <= MAX - total => Some(total + n),
            (_, None) if self.limit.is_some() => return Err("missing token count"),
            (None, _) | (_, None) => None,
            _ => return Err("invalid token count"),
        };
        // Never publish a partial sum when an attempt has no price.
        self.cost = self
            .cost
            .take()
            .and_then(|total| Some(total + price(charge)?));
        Ok(())
    }

    pub fn exhausted(&self) -> bool {
        matches!((self.tokens, self.limit), (Some(n), Some(limit)) if n >= limit)
    }

    pub fn cost(&self) -> Option<f64> {
        self.cost
            .as_ref()?
            .to_string()
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
    }
}

// Match Core's decimal spelling of finite provider numbers. Never parse an
// arbitrary gateway exponent directly into an unbounded decimal.
fn decimal(value: &Value) -> Option<BigDecimal> {
    let n = value.as_f64().filter(|n| *n >= 0.0)?;
    serde_json::to_string(&n).ok()?.parse().ok()
}

fn price(charge: &Value) -> Option<BigDecimal> {
    let reported = &charge["cost"];
    let parsed = reported
        .as_str()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    if let Some(cost) = decimal(parsed.as_ref().unwrap_or(reported)) {
        return Some(cost);
    }
    // Core accepts integral JSON numbers regardless of decimal spelling.
    let count = |key: &str| {
        charge[key]
            .as_f64()
            .filter(|n| (0.0..=MAX as f64).contains(n) && n.fract() == 0.0)
            .map(|n| n as u64)
    };
    let input = count("inputTokens")?;
    let output = count("outputTokens")?;
    let cached = count("cachedInputTokens")
        .filter(|n| *n <= input)
        .unwrap_or(0);
    let rate = &charge["rate"];
    let normal = decimal(&rate["input"])?;
    let hit = decimal(rate.get("cachedInput").unwrap_or(&rate["input"]))?;
    let amount = normal * (input - cached) + hit * cached + decimal(&rate["output"])? * output;
    Some(amount * BigDecimal::new(1.into(), 6))
}
