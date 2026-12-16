use serde::Deserialize;
use serde_json::Value;

const TIERS: [&str; 3] = ["routine", "reasoning", "advanced"];

// The host supplies classification results and rates keyed by tier. An
// inconclusive classification must not silently opt into the cheapest model.
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Routing {
    classification: Option<Value>,
    needs_reasoning: bool,
    min_confidence: Option<f64>,
    eligible: Option<Vec<String>>,
    rates: Value,
}

fn price(rate: &Value) -> Option<(f64, f64)> {
    let valid = |v: &Value| v.as_f64().filter(|n| *n >= 0.0);
    if let Some(cached) = rate.get("cachedInput") {
        valid(cached)?;
    }
    let success = match &rate["successRate"] {
        Value::Null => 1.0,
        value => valid(value)?,
    };
    let input = valid(&rate["input"])?;
    let output = valid(&rate["output"])?;
    match success {
        0.0 => Some((f64::INFINITY, f64::INFINITY)),
        n if n <= 1.0 => Some((input / n, output / n)),
        _ => None,
    }
}

pub fn attempts(input: Value) -> Result<Vec<&'static str>, &'static str> {
    if !input.is_null() && !input.is_object() {
        return Err("invalid routing input");
    }
    let classified = input.get("classification").is_some();
    let policy: Routing = serde_json::from_value::<Option<Routing>>(input)
        .map_err(|_| "invalid routing input")?
        .unwrap_or_default();
    let result = policy.classification.unwrap_or_default();
    let confident = result["choice"] == "routine"
        && result["confidence"]
            .as_f64()
            .is_some_and(|c| c >= policy.min_confidence.unwrap_or(0.8) && c <= 1.0);
    let minimum = if result["choice"] == "advanced" {
        2
    } else if policy.needs_reasoning || (classified && !confident) {
        1
    } else {
        0
    };

    let mut tiers = TIERS[minimum..]
        .iter()
        .copied()
        .filter(|tier| {
            policy
                .eligible
                .as_ref()
                .is_none_or(|list| list.iter().any(|t| t == *tier))
        })
        .collect::<Vec<_>>();
    if tiers.is_empty() {
        return Err("no eligible model meets the required tier");
    }
    // Skip a tier only if a stronger one is cheaper on at least one axis
    // and no more expensive on the other. Never guess the token mix.
    let mut attempts = Vec::new();
    while !tiers.is_empty() {
        let mut best = 0;
        for i in 1..tiers.len() {
            if let (Some((a, b)), Some((x, y))) = (
                price(&policy.rates[tiers[best]]),
                price(&policy.rates[tiers[i]]),
            ) {
                if x <= a && y <= b && (x < a || y < b) {
                    best = i;
                }
            }
        }
        attempts.push(tiers[best]);
        tiers.drain(..=best);
    }
    Ok(attempts)
}
