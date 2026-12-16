// Pure account updates. The host owns the account key, atomic transaction
// and hold identity. An absent price never silently releases the USD budget.
use super::{
    usage::{decimal, MAX},
    Turn,
};
use bigdecimal::BigDecimal;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Policy {
    token_limit: u64,
    cost_limit: Value,
    reserve_tokens: u64,
    reserve_cost: Value,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Hold {
    tokens: u64,
    usd: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Account {
    tokens: u64,
    usd: String,
    unpriced: bool,
    unknown_tokens: bool,
    holds: BTreeMap<String, Hold>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Transaction {
    account: Option<Account>,
    id: String,
    policy: Option<Policy>,
    pending: Option<Value>,
}

// Accept persisted non-negative decimals only. A snapshot cannot supply
// arbitrary exponents or materialize an unbounded integer.
fn amount(value: &str) -> Result<BigDecimal, &'static str> {
    if value.len() > 700 || !value.bytes().all(|c| c.is_ascii_digit() || c == b'.') {
        return Err("invalid balance");
    }
    value.parse().map_err(|_| "invalid balance")
}
fn sum(a: u64, b: u64) -> Result<u64, &'static str> {
    a.checked_add(b)
        .filter(|n| *n <= MAX)
        .ok_or("invalid token balance")
}

impl Turn {
    pub(super) fn transact(&self, data: &str) -> Result<String, &'static str> {
        let Transaction {
            account,
            id,
            policy,
            pending,
        } = serde_json::from_str(data).map_err(|_| "invalid account")?;
        if id.trim().is_empty() {
            return Err("invalid hold");
        }
        let mut row = account.unwrap_or_else(|| Account {
            tokens: 0,
            usd: "0".into(),
            unpriced: false,
            unknown_tokens: false,
            holds: BTreeMap::new(),
        });
        let mut usd = amount(&row.usd)?;
        if let Some(p) = policy {
            let cap = decimal(&p.cost_limit).ok_or("invalid cost limit")?;
            let cost = decimal(&p.reserve_cost)
                .filter(|n| n > &BigDecimal::from(0))
                .ok_or("invalid cost reservation")?;
            if p.token_limit > MAX
                || p.reserve_tokens == 0
                || p.reserve_tokens > MAX
                || row.holds.contains_key(&id)
            {
                return Err("invalid reservation");
            }
            let mut tokens = sum(0, row.tokens)?;
            for hold in row.holds.values() {
                tokens = sum(tokens, hold.tokens)?;
                usd += amount(&hold.usd)?;
            }
            let remaining = p.token_limit.saturating_sub(tokens);
            let granted = !row.unpriced
                && !row.unknown_tokens
                && p.reserve_tokens <= remaining
                && &usd + &cost <= cap;
            if granted {
                row.holds.insert(
                    id,
                    Hold {
                        tokens: p.reserve_tokens,
                        usd: cost.normalized().to_plain_string(),
                    },
                );
            }
            return Ok(json!({"account":row,"granted":granted,"tokens":p.reserve_tokens,"cost":p.reserve_cost}).to_string());
        }
        row.holds.remove(&id).ok_or("missing hold")?;
        let mut usage = self.usage.clone();
        if let Some(report) = pending {
            // A callback may fail before a turn receipt is sent.
            usage.record(
                self.interrupted_stage.unwrap_or_else(|| self.stage()),
                report["tokens"].as_u64(),
                &report["charge"],
            )?;
        }
        row.tokens = sum(row.tokens, usage.known_tokens)?;
        row.usd = (usd + usage.known_cost).normalized().to_plain_string();
        row.unknown_tokens |= usage.tokens.is_none();
        row.unpriced |= usage.unpriced;
        Ok(json!({"account":row,"attempts":usage.attempts}).to_string())
    }
}
