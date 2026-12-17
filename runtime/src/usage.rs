use bigdecimal::BigDecimal;
use serde_json::Value;

pub(super) const MAX: u64 = (1 << 53) - 1;

#[derive(Clone, Default)]
pub struct Usage {
    pub tokens: Option<u64>,
    input: Option<u64>,
    output: Option<u64>,
    pub known_tokens: u64,
    pub known_cost: BigDecimal,
    pub unpriced: bool,
    pub attempts: Vec<Value>,
    pub rates: Value,
    limit: Option<u64>,
    usd_limit: Option<BigDecimal>,
}

impl Usage {
    pub fn new() -> Self {
        Self {
            tokens: Some(0),
            input: Some(0),
            output: Some(0),
            ..Default::default()
        }
    }

    pub fn limit(&mut self, limit: u64) -> Result<(), &'static str> {
        if limit > MAX {
            return Err("invalid token limit");
        }
        self.limit = Some(self.limit.map_or(limit, |n| n.min(limit)));
        Ok(())
    }

    pub fn grant(&mut self, grant: &Value) -> Result<(), &'static str> {
        self.limit(grant["tokens"].as_u64().ok_or("invalid grant")?)?;
        self.usd_limit = Some(decimal(&grant["cost"]).ok_or("invalid grant")?);
        Ok(())
    }

    pub fn record(
        &mut self,
        stage: &str,
        tokens: Option<u64>,
        charge: &Value,
    ) -> Result<(), &'static str> {
        if let Some(n) = tokens {
            if n > MAX - self.known_tokens {
                return Err("invalid token count");
            }
            self.known_tokens += n;
            self.tokens = self.tokens.map(|_| self.known_tokens);
        } else {
            self.tokens = None;
        }
        let input = count(&charge["inputTokens"]);
        let output = count(&charge["outputTokens"]);
        // A missing breakdown never invalidates a separately reported total or price.
        self.input = sum(self.input, input);
        self.output = sum(self.output, output);
        let cost = price(charge, &self.rates[stage], input, output);
        if let Some(n) = &cost {
            self.known_cost += n;
        } else {
            self.unpriced = true;
        }
        // A classifier may fail before its grant metadata can be decoded.
        self.attempts.push(serde_json::json!({"stage":stage,"tokens":tokens,"usd":cost.map(|n|n.normalized().to_plain_string())}));
        Ok(())
    }

    pub fn add(
        &mut self,
        stage: &str,
        tokens: Option<u64>,
        charge: &Value,
    ) -> Result<(), &'static str> {
        self.record(stage, tokens, charge)?;
        if tokens.is_none() && self.limit.is_some() {
            return Err("missing token count");
        }
        Ok(())
    }

    pub fn exhausted(&self) -> bool {
        matches!((self.tokens,self.limit),(Some(n),Some(limit)) if n>=limit)
            || self
                .usd_limit
                .as_ref()
                .is_some_and(|limit| self.unpriced || &self.known_cost >= limit)
    }

    pub fn summary(&self) -> Value {
        serde_json::json!({
            "inputTokens": self.input,
            "outputTokens": self.output,
            "totalTokens": self.tokens,
            "cost": self.cost(),
        })
    }

    fn cost(&self) -> Option<f64> {
        if self.unpriced {
            return None;
        }
        self.known_cost
            .to_string()
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())
    }
}

// Match Core's decimal spelling of finite provider numbers. Never parse an
// arbitrary gateway exponent directly into an unbounded decimal.
pub(super) fn decimal(value: &Value) -> Option<BigDecimal> {
    let n = value.as_f64().filter(|n| *n >= 0.0)?;
    serde_json::to_string(&n).ok()?.parse().ok()
}

// Match Core's safe integers, including integral JSON numbers such as 4.0.
fn count(value: &Value) -> Option<u64> {
    value
        .as_f64()
        .filter(|n| (0.0..=MAX as f64).contains(n) && n.fract() == 0.0)
        .map(|n| n as u64)
}

fn sum(total: Option<u64>, next: Option<u64>) -> Option<u64> {
    let n = total? + next?;
    (n <= MAX).then_some(n)
}

fn price(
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
