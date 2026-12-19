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

#[test]
fn reviewed_reads() {
    use std::cell::RefCell;
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../test/fixtures/tool-contract/agent-reads.v1.json"
    ))
    .unwrap();
    for case in cases {
        let (mut replies, mut verdicts) = (
            case["generate"].as_array().unwrap().iter(),
            case["review"].as_array().unwrap().iter(),
        );
        let name = case["name"].as_str().unwrap();
        let enabled = Cell::new(true);
        let history = RefCell::new(Vec::new());
        let stock = Tool::read("stock", "sku", |sku| {
            let count = match sku {
                "red" => 12,
                "white" => 4,
                _ => panic!("unknown sku"),
            };
            history
                .borrow_mut()
                .push(json!({"call":{"name":"stock","args":{"sku":sku}},"result":count}));
            Ok(json!(count))
        })
        .enabled(|| enabled.get());
        let mut agent = Agent::new(
            |_, request| {
                assert_eq!(request["evidence"], json!(*history.borrow()));
                assert!(request.get("steerable").is_none());
                if request.get("review").is_some() {
                    enabled.set(name != "revoked");
                    return Ok(verdicts.next().unwrap().clone());
                }
                assert!(request["generate"].get("view").is_none());
                assert!(request["generate"].get("tier").is_none());
                let reply = replies.next().unwrap().as_str().unwrap();
                Ok(match reply.strip_prefix('@') {
                    Some(sku) => json!({"calls":[{"name":"stock","args":{"sku":sku}}]}),
                    None => json!({"text":reply}),
                })
            },
            [stock],
        );
        let result = agent.run(name);
        if name == "revoked" {
            assert_eq!(result, Err("access changed"));
        } else {
            assert_eq!(
                result.unwrap(),
                case["generate"]
                    .as_array()
                    .unwrap()
                    .last()
                    .unwrap()
                    .as_str()
                    .unwrap()
            );
        }
        assert_eq!(replies.len() + verdicts.len(), 0);
        let reads: Vec<_> = history
            .borrow()
            .iter()
            .map(|r| r["call"]["args"]["sku"].clone())
            .collect();
        assert_eq!(json!(reads), case["reads"]);
    }
}

#[test]
fn direct_steps_and_wire_receipts_have_identical_results() {
    let mut direct = turn_probe::start_default(json!([])).unwrap();
    let mut wire = Turn::open(20, "[]").unwrap();
    for value in [Value::Null, json!({"text":"hello"}), json!("accept")] {
        let next = step(&mut wire, json!({"value":value}));
        assert_eq!(direct.step_value(value).unwrap(), next);
    }
}

#[test]
fn correct_only_from_the_current_question_and_rejected_sku() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../../test/fixtures/tool-contract/argument-correction.v1.json"
    ))
    .unwrap();
    for case in cases {
        let question = case["question"].as_str().unwrap();
        let initial = case["initialSku"].as_str().unwrap();
        let reads = Cell::new(0);
        let stock = Tool::read("stock", "sku", |sku| {
            assert_eq!(sku, question);
            reads.set(reads.get() + 1);
            Ok(json!(if sku == "red" { 12 } else { 4 }))
        });
        let model = |question: &str, request: &Value| {
            let rejected = &request["generate"]["rejectedArguments"];
            let result = &request["evidence"][0]["result"];
            if let Some(review) = request.get("review") {
                assert!(request.get("generate").is_none());
                assert!(request.get("rejectedArguments").is_none());
                if let Some(text) = review["text"].as_str() {
                    assert_eq!(text, result.to_string());
                    return Ok(json!("accept"));
                }
                return Ok(json!(if review["args"]["sku"] == question {
                    "accept"
                } else {
                    "arguments"
                }));
            }
            if !result.is_null() {
                assert!(rejected.is_null());
                return Ok(json!({"text":result.to_string()}));
            }
            let sku = match rejected["sku"].as_str() {
                None => initial,
                Some(sku) if sku == initial && sku != question => question,
                _ => return Err("unexpected rejected SKU"),
            };
            Ok(json!({"calls":[{"name":"stock","args":{"sku":sku}}]}))
        };
        let mut agent = Agent::new(model, [stock]);
        assert_eq!(
            agent.run(question).unwrap(),
            if question == "red" { "12" } else { "4" }
        );
        assert_eq!(reads.get(), 1);
    }
}
