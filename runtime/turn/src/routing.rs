use crate::tiers::Route;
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

pub fn attempts(input: Value) -> Result<Vec<&'static str>, &'static str> {
    if !input.is_null() && !input.is_object() {
        return Err("invalid routing input");
    }
    let classified = input.get("classification").is_some();
    let policy: Routing = serde_json::from_value::<Option<Routing>>(input)
        .map_err(|_| "invalid routing input")?
        .unwrap_or_default();
    let result = policy.classification.unwrap_or_default();
    let mut route = Route::default();
    route.begin(
        classified,
        result["choice"] == "routine",
        result["choice"] == "advanced",
        result["confidence"].as_f64().unwrap_or(f64::NAN),
        policy.min_confidence.unwrap_or(0.8),
        policy.needs_reasoning,
    );
    for (index, tier) in TIERS.iter().enumerate() {
        if policy
            .eligible
            .as_ref()
            .is_some_and(|list| !list.iter().any(|t| t == tier))
        {
            continue;
        }
        let rate = &policy.rates[*tier];
        let number = |v: &Value| v.as_f64().unwrap_or(f64::NAN);
        route.offer(
            index,
            number(&rate["input"]),
            number(&rate["output"]),
            rate.get("cachedInput").map_or(0.0, number),
            if rate["successRate"].is_null() {
                1.0
            } else {
                number(&rate["successRate"])
            },
        );
    }
    let attempts: Vec<_> = route.map(|i| TIERS[i]).collect();
    if attempts.is_empty() {
        return Err("no eligible model meets the required tier");
    }
    Ok(attempts)
}
