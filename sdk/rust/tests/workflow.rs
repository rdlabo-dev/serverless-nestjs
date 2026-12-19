use agent_inside::{Agent, Reply, Tool, Turn};
use serde_json::{Value, json};
use std::cell::Cell;

fn stock_call() -> Value {
    json!({"calls":[{"name":"stock","args":{"sku":"red"}}]})
}

fn lookup(_: &str, request: &Value) -> Reply {
    let evidence = &request["evidence"];
    if let Some(review) = request.get("review") {
        if review["text"].is_string() {
            assert_eq!(review["text"], evidence[0]["result"].to_string());
        }
        return Ok(json!("accept"));
    }
    if evidence.as_array().unwrap().is_empty() {
        assert_eq!(request["tools"][0]["name"], "stock");
        return Ok(stock_call());
    }
    Ok(json!({"text":evidence[0]["result"].to_string()}))
}

#[test]
fn refresh_stock_from_the_application() {
    let count = Cell::new(12);
    let stock = Tool::read("stock", "sku", |sku| {
        assert_eq!(sku, "red");
        Ok(json!(count.get()))
    });
    let mut agent = Agent::new(lookup, [stock]);
    assert_eq!(agent.run("Red stock?"), Ok("12".into()));
    count.set(11);
    assert_eq!(agent.run("Red stock?"), Ok("11".into()));
}

#[test]
fn revoke_before_execution_and_hide_on_next_run() {
    let allowed = Cell::new(true);
    let stock =
        Tool::read("stock", "sku", |_| panic!("unauthorized read")).enabled(|| allowed.get());
    let mut agent = Agent::new(
        |q, r| {
            if !allowed.get() {
                assert_eq!(r["tools"], json!([]));
                return Err("hidden");
            }
            if r.get("review").is_some() {
                allowed.set(false);
            }
            lookup(q, r)
        },
        [stock],
    );
    assert_eq!(agent.run("Red stock?"), Err("access changed"));
    assert_eq!(agent.run("Red stock?"), Err("hidden"));
}

#[test]
fn invalid_inputs_never_execute() {
    for args in [json!({"sku":42}), json!({}), json!({"sku":"red","other":1})] {
        let stock = Tool::read("stock", "sku", |_| panic!("invalid read"));
        let mut agent = Agent::new(
            |_, r| {
                assert!(r.get("review").is_none());
                Ok(json!({"calls":[{"name":"stock","args":args}]}))
            },
            [stock],
        );
        assert!(agent.run("Red stock?").is_err());
    }
}

fn step(turn: &mut Turn, receipt: Value) -> Value {
    serde_json::from_str(&turn.step(&receipt.to_string()).unwrap()).unwrap()
}

#[test]
fn recheck_approval_and_reconcile_claim_without_writing_twice() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../test/fixtures/tool-contract/approval.v1.json"
    ))
    .unwrap();
    let catalog = json!([{"name":fixture["tool"],"kind":"action","contractVersion":"1","parameters":fixture["parameters"]}]).to_string();
    let call = json!({"name":fixture["tool"],"args":fixture["input"]});
    let preview = &fixture["initialPreview"];
    let pending = json!({"operation":"op","question":"book","budgetScope":"shop","state":"pending","contractVersion":"1","call":call,"previewResult":preview});
    let start = |saved: &Value| json!({"value":null,"operation":"op","journal":{"question":"book","budgetScope":"shop","saved":saved}});
    let mut turn = Turn::open(0, &catalog).unwrap();
    assert_eq!(step(&mut turn, start(&pending))["preview"], call);
    assert_eq!(
        step(&mut turn, json!({"value":preview}))["pending"],
        pending
    );
    let claim = step(
        &mut turn,
        json!({"value":{"authorized":true,"valid":true,"revision":preview["revision"],"approved":pending}}),
    );
    assert_eq!(claim["claim"]["state"], "claimed");
    turn.close();

    let mut resumed = Turn::open(0, &catalog).unwrap();
    let request = step(&mut resumed, start(&claim["claim"]));
    assert_eq!(request["reconcile"], call);
    assert!(request.get("execute").is_none());
    let result = step(
        &mut resumed,
        json!({"value":{"status":"completed","text":"Updated"}}),
    );
    assert_eq!(result["complete"], "Updated");
    assert!(result.get("execute").is_none());
}

#[test]
fn reject_malformed_receipts_without_affecting_another_turn() {
    assert!(Turn::open(1, "{}").is_err());
    let mut first = Turn::open(1, "[]").unwrap();
    let mut second = Turn::open(1, "[]").unwrap();
    assert!(first.step("invalid").is_err());
    assert!(first.step(r#"{"value":null}"#).is_err());
    assert!(step(&mut second, json!({"value":null}))["generate"].is_object());
}
