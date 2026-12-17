use bigdecimal::BigDecimal;
use serde_json::Value;

use crate::{
    billing::{count, decimal, price},
    limits::{self, MAX, sum},
};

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
        self.known_tokens =
            sum(Some(self.known_tokens), Some(tokens.unwrap_or(0))).ok_or("invalid token count")?;
        self.tokens =
            limits::complete(self.known_tokens, self.tokens.is_none() || tokens.is_none());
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
        limits::exhausted(self.tokens, self.limit, false)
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
