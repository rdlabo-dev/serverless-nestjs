//! Two independent questions against an authenticated shop's live inventory.
use agent_inside::{Agent, Reply, Tool};
use serde_json::{Value, json};
use std::{cell::Cell, collections::HashMap};

const QUESTION: &str = "How many red bottles are left?";

// A local model for one fixed question. Review both the lookup and the answer.
fn scripted_model(question: &str, request: &Value) -> Reply {
    assert_eq!(question, QUESTION);
    assert!(!request.to_string().contains("shop-"));
    assert_eq!(request["tools"][0]["name"], "stock");

    let lookup = json!({"name":"stock", "args":{"sku":"red"}});
    let expected = match request["evidence"][0]["result"].as_u64() {
        None => {
            assert_eq!(request["evidence"], json!([]));
            lookup
        }
        Some(count) => {
            assert!(matches!(count, 12 | 11));
            assert_eq!(request["evidence"], json!([{"call":lookup,"result":count}]));
            json!({"text":count.to_string()})
        }
    };
    if let Some(proposal) = request.get("review") {
        return Ok(json!(if proposal == &expected {
            "accept"
        } else {
            "retry"
        }));
    }
    if expected.get("name").is_some() {
        return Ok(json!({"calls":[expected]}));
    }
    Ok(expected)
}

fn main() -> Result<(), &'static str> {
    let stores = HashMap::from([
        ("shop-a", HashMap::from([("red", Cell::new(12_u32))])),
        ("shop-b", HashMap::from([("red", Cell::new(99))])),
    ]);
    // The application resolves the authenticated shop before creating the tool.
    let inventory = &stores["shop-a"];
    let reads = Cell::new(0);
    let stock = Tool::read("stock", "sku", |sku| {
        reads.set(reads.get() + 1);
        let count = inventory.get(sku).ok_or("unknown SKU")?;
        Ok(json!(count.get()))
    });
    let mut agent = Agent::new(scripted_model, [stock]);
    let before = agent.run(QUESTION)?;
    assert_eq!(before, "12");
    assert_eq!(reads.get(), 1);

    // A checkout in the application changes the stock between questions.
    let red = &inventory["red"];
    red.set(red.get().checked_sub(1).ok_or("out of stock")?);
    let after = agent.run(QUESTION)?;
    assert_eq!(after, "11");
    assert_eq!(reads.get(), 2);
    assert_eq!(stores["shop-b"]["red"].get(), 99);
    println!("Red bottles before sale: {before}, after sale: {after}");
    Ok(())
}
