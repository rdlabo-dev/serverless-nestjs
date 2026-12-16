use super::*;

fn inventory() -> Turn {
    start(
        5,
        r#"[
      {"name":"stock","kind":"read","fields":{"sku":"string"}},
      {"name":"reserve","kind":"action","fields":{"sku":"string"}}
    ]"#,
    )
    .unwrap()
}

#[test]
fn reply_only_survives_retries_and_cannot_reopen_tools() {
    for verdict in ["clarify", "blocked"] {
        let mut turn = inventory();
        turn.advance(Value::Null).unwrap();
        let answer = json!({"text":"Which wine?"});
        turn.advance(answer.clone()).unwrap();
        for response in [verdict, "retry"] {
            let request = turn.advance(json!(response)).unwrap();
            assert_eq!(request["generate"]["tools"], json!([]));
            let required = if verdict == "clarify" {
                "ask_user"
            } else {
                "explain_blocker"
            };
            assert_eq!(request["generate"]["required"], required);
            let reply = if verdict == "clarify" {
                "question"
            } else {
                "limitation"
            };
            turn.advance(json!({"text":"Which wine?", "reply":reply}))
                .unwrap();
        }
        assert_eq!(
            turn.advance(json!("lookup")).unwrap(),
            json!({"stop":"max_steps"})
        );
    }
}

#[test]
fn reject_writes_even_if_the_model_ignores_the_repair() {
    for verdict in ["clarify", "blocked", "lookup"] {
        let mut turn = inventory();
        turn.advance(Value::Null).unwrap();
        turn.advance(json!({"text":"12"})).unwrap();
        turn.advance(json!(verdict)).unwrap();
        if verdict == "lookup" {
            let next = turn.advance(json!({"text":"12"})).unwrap();
            assert_eq!(next["generate"]["tools"], json!(["stock"]));
            assert_eq!(next["generate"]["tier"], "reasoning");
        }
        let write = json!({"calls":[{"name":"reserve","args":{"sku":"red"}}]});
        assert!(turn.advance(write).is_err());
    }
}

#[test]
fn malformed_approval_receipts_close_the_turn() {
    for receipt in [
        r#"[true,null,null]"#,
        r#"{"value":false,"value":true}"#,
        "true",
    ] {
        let mut turn = inventory();
        turn.step_json(r#"{"value":null}"#).unwrap();
        turn.step_json(r#"{"value":{"calls":[{"name":"reserve","args":{"sku":"red"}}]}}"#)
            .unwrap();
        let approval = turn.step_json(r#"{"value":"accept"}"#).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&approval).unwrap()["approve"]["name"],
            "reserve"
        );
        assert_eq!(turn.step_json(receipt).unwrap_err(), "invalid receipt");
        assert_eq!(
            turn.step_json(r#"{"value":true}"#).unwrap_err(),
            "closed turn"
        );
    }
}

#[test]
fn review_never_approves_a_write() {
    for decision in [
        Value::Null,
        json!(false),
        json!(1),
        json!("true"),
        json!({"approved":true}),
    ] {
        let mut turn = inventory();
        let call = json!({"name":"reserve","args":{"sku":"red"}});
        turn.advance(Value::Null).unwrap();
        turn.advance(json!({"calls":[call]})).unwrap();
        assert_eq!(
            turn.advance(json!("accept")).unwrap(),
            json!({"approve":call})
        );
        assert_eq!(
            turn.advance(decision).unwrap(),
            json!({"stop":"confirmation_required"})
        );
        assert!(turn.advance(json!(true)).is_err());
    }
}

#[test]
fn a_write_receipt_closes_the_turn_even_if_malformed() {
    for receipt in [json!(["Reserved red."]), Value::Null] {
        let mut turn = inventory();
        turn.advance(Value::Null).unwrap();
        turn.advance(json!({"calls":[{"name":"reserve","args":{"sku":"red"}}]}))
            .unwrap();
        let approval = turn.advance(json!("accept")).unwrap();
        let dispatch = turn.advance(json!(true)).unwrap();
        assert_eq!(dispatch, json!({"execute":[approval["approve"]]}));
        assert_eq!(turn.advance(receipt.clone()).is_ok(), receipt.is_array());
        assert!(turn.advance(Value::Null).is_err());
    }
}

#[test]
fn reject_positional_calls_and_ambiguous_tools() {
    assert!(start(
        1,
        r#"[
        {"name":"stock","kind":"read","fields":{}},
        {"name":"stock","kind":"action","fields":{}}
    ]"#
    )
    .is_err());
    let mut turn = inventory();
    turn.advance(Value::Null).unwrap();
    assert!(turn
        .advance(json!({"calls":[["stock", {"sku":"red"}]]}))
        .is_err());
}

#[test]
fn reject_mixed_or_duplicate_batches_before_review() {
    for name in ["reserve", "stock"] {
        let mut turn = start(
            5,
            r#"[
          {"name":"stock","kind":"read","fields":{"sku":"string","qty":"integer"}},
          {"name":"reserve","kind":"action","fields":{"sku":"string","qty":"integer"}}
        ]"#,
        )
        .unwrap();
        turn.advance(Value::Null).unwrap();
        let batch = json!({"calls":[{"name":"stock","args":{"sku":"red","qty":2}},
                                    {"name":name,"args":{"qty":2,"sku":"red"}}]});
        let next = turn.advance(batch);
        if name == "reserve" {
            assert!(next.is_err());
        } else {
            let retry = next.unwrap();
            assert_eq!(retry["rejection"], "duplicate_call");
            assert!(retry.get("generate").is_some());
        }
    }
}

#[test]
fn rejected_generation_obeys_budget_and_cannot_replace_approval() {
    let mut turn = inventory();
    turn.step_json(r#"{"value":null,"maxTokens":10}"#).unwrap();
    let receipt = r#"{"value":null,"tokens":5,"rejection":"invalid_call"}"#;
    let retry = turn.step_json(receipt).unwrap();
    assert!(serde_json::from_str::<Value>(&retry).unwrap()["generate"].is_object());
    let stop = serde_json::from_str::<Value>(&turn.step_json(receipt).unwrap()).unwrap();
    assert_eq!(stop["stop"], "budget_exceeded");
    assert_eq!(stop["totalTokens"], 10);

    let mut turn = inventory();
    turn.advance(Value::Null).unwrap();
    turn.advance(json!({"calls":[{"name":"reserve","args":{"sku":"red"}}]}))
        .unwrap();
    turn.advance(json!("accept")).unwrap();
    assert!(turn.step_json(receipt).is_err());
    assert!(turn.step_json(r#"{"value":true}"#).is_err());
}

#[test]
fn retry_rejects_a_different_terminal_kind_before_review() {
    let mut turn = inventory();
    turn.advance(Value::Null).unwrap();
    let question = json!({"text":"Which wine?", "reply":"question"});
    turn.advance(question.clone()).unwrap();
    let next = turn.advance(json!("retry")).unwrap();
    assert_eq!(next["generate"]["tools"], json!([]));
    assert_eq!(next["generate"]["required"], "ask_user");
    let wrong = turn
        .advance(json!({"text":"12", "reply":"answer"}))
        .unwrap();
    assert_eq!(wrong["rejection"], "unavailable");
    assert_eq!(wrong["generate"]["required"], "ask_user");
    turn.advance(question).unwrap();
    let next = turn.advance(json!("lookup")).unwrap();
    assert_eq!(next["generate"]["tools"], json!(["stock"]));
    assert!(next["generate"]["required"].is_null());
}

#[test]
fn typed_retry_cannot_drop_its_review_kind() {
    for reply in ["question", "limitation"] {
        for missing in [json!({"text":"12"}), json!({"text":"12","reply":null})] {
            let mut turn = inventory();
            turn.advance(Value::Null).unwrap();
            let first = turn
                .advance(json!({"text":"More?", "reply":reply}))
                .unwrap();
            turn.advance(json!("retry")).unwrap();
            let next = turn.advance(missing).unwrap();
            assert_eq!(next["rubric"], first["rubric"]);
        }
    }
}

#[test]
fn untyped_retries_keep_the_sdk_rubric() {
    for reason in ["clarify", "blocked"] {
        let mut turn = inventory();
        turn.advance(Value::Null).unwrap();
        let text = json!({"text":"Which day?"});
        let first = turn.advance(text.clone()).unwrap();
        turn.advance(json!(reason)).unwrap();
        turn.advance(text.clone()).unwrap();
        turn.advance(json!("retry")).unwrap();
        assert_eq!(turn.advance(text).unwrap()["rubric"], first["rubric"]);
    }
}

#[test]
fn closed_shapes_apply_to_approval_recovery_and_reject_unsupported_catalogs() {
    let line = json!({"type":"object", "additionalProperties":false, "required":["sku"],
        "properties":{"sku":{"type":"string","enum":["red","blue"]},"note":{"type":["string","null"]}}});
    let catalog = |item: Value| {
        json!([{"name":"reserve","kind":"action","parameters":{
            "type":"object","additionalProperties":false,"required":["lines"],
            "properties":{"lines":{"type":"array","items":item}}
        }}])
        .to_string()
    };
    for invalid in [
        json!({"type":"object","properties":{}}),
        json!({"type":"object","properties":{},"additionalProperties":false,"required":["missing"]}),
        json!({"type":"array"}),
        json!({"anyOf":[{"type":"integer"},{"type":"null"}],"minimum":1}),
        json!({"type":"string","enum":[false]}),
        json!({"anyOf":[{"type":"string"},{"type":"integer"}]}),
    ] {
        assert!(start(2, &catalog(invalid)).is_err());
    }
    for item in [
        json!({"sku":"green"}),
        json!({"sku":"red","extra":true}),
        json!({"sku":"red","note":1}),
        json!({"note":null}),
    ] {
        let mut turn = start(2, &catalog(line.clone())).unwrap();
        let saved =
            json!({"question":"Reserve", "call":{"name":"reserve","args":{"lines":[item]}}});
        let request = turn.recover(Journal {
            question: "Reserve".into(),
            saved,
        });
        assert_eq!(request, json!({"stop":"thread_conflict"}));
    }
}

#[test]
fn constraints_survive_without_a_native_validator() {
    use crate::schema::Schema;
    for (schema, valid, invalid) in [
        (
            json!({"type":"integer","minimum":-1,"maximum":1}),
            json!(-1),
            json!(2),
        ),
        (
            json!({"type":"integer","exclusiveMinimum":0,"exclusiveMaximum":2}),
            json!(1),
            json!(0),
        ),
        (
            json!({"type":"array","items":{"type":"string"},"minItems":1,"maxItems":2}),
            json!(["a"]),
            json!([]),
        ),
        (
            json!({"type":"string","minLength":1,"maxLength":1}),
            json!("🍷"),
            json!("赤白"),
        ),
    ] {
        let compiled = Schema::parse(&schema).unwrap();
        assert!(compiled.accepts(&valid));
        assert!(!compiled.accepts(&invalid));
    }
}

#[test]
fn redirect_discards_pending_approval_without_refunding_tokens() {
    let mut t = inventory();
    t.step_json(r#"{"value":null,"maxTokens":10}"#).unwrap();
    t.step_json(r#"{"value":{"calls":[{"name":"reserve","args":{"sku":"red"}}]},"tokens":4}"#)
        .unwrap();
    let next = t
        .step_json(r#"{"value":"accept","tokens":3,"steer":"Stock only"}"#)
        .unwrap();
    let next: Value = serde_json::from_str(&next).unwrap();
    assert_eq!(next["generate"]["redirect"], "Stock only");
    let stop = t
        .step_json(r#"{"value":{"text":"done"},"tokens":3}"#)
        .unwrap();
    assert!(stop.contains("budget_exceeded"));
}

#[test]
fn restarted_page_hides_only_older_pages_of_its_query() {
    let mut t = start(
        5,
        r#"[{"name":"list","kind":"read","fields":{"cursor":"string","sku":"string"}}]"#,
    )
    .unwrap();
    t.advance(Value::Null).unwrap();
    let mut next = Value::Null;
    for (sku, cursor, text, restarted) in [
        ("red", "", "old", false),
        ("white", "", "other", false),
        ("red", "a", "new", true),
    ] {
        t.advance(json!({"calls":[{"name":"list","args":{"sku":sku,"cursor":cursor}}]}))
            .unwrap();
        t.advance(json!("accept")).unwrap();
        next = t
            .advance(json!([{"text":text,"nextCursor":null,"restarted":restarted}]))
            .unwrap();
    }
    assert_eq!(next["generate"]["view"]["hidden"], json!([0]));
}

#[test]
fn steering_cannot_reopen_a_terminal_provider_failure() {
    let mut t = inventory();
    t.step_json(r#"{"value":null}"#).unwrap();
    let stop = t
        .step_json(r#"{"value":null,"failure":{"reason":"authentication"},"steer":"try again"}"#)
        .unwrap();
    assert!(stop.contains("unavailable"));
}

#[test]
fn pending_approval_resumes_only_the_saved_call_and_rechecks_authority() {
    let action = json!({"name":"reserve","args":{"sku":"red"}});
    let start_request = |saved: Value| {
        json!({"value":null, "journal":{
        "question":"Reserve", "saved":saved}, "operation":"order-1"})
    };
    let step = |turn: &mut Turn, request: Value| -> Value {
        serde_json::from_str(&turn.step_json(&request.to_string()).unwrap()).unwrap()
    };
    let mut turn = inventory();
    step(&mut turn, start_request(Value::Null));
    step(&mut turn, json!({"value":{"calls":[action]}}));
    assert_eq!(
        step(&mut turn, json!({"value":"accept"}))["approve"],
        action
    );
    let pending = step(&mut turn, json!({"value":false}))["pending"].clone();
    assert_eq!(pending["call"], action);
    assert_eq!(pending["operation"], "order-1");
    let mut other = pending.clone();
    other["operation"] = json!("other");
    assert_eq!(
        step(&mut inventory(), start_request(other))["stop"],
        "thread_conflict"
    );
    let mut resumed = inventory();
    assert_eq!(
        step(&mut resumed, start_request(pending.clone()))["approve"],
        action
    );
    let claim = step(&mut resumed, json!({"value":true}))["claim"].clone();
    assert_eq!(claim["call"], action);
    assert_eq!(claim["state"], "claimed");
    assert_eq!(
        step(&mut resumed, json!({"value":false}))["stop"],
        "thread_conflict"
    );
    assert_eq!(
        step(&mut inventory(), start_request(claim))["reconcile"],
        action
    );
    let mut winner = inventory();
    step(&mut winner, start_request(pending));
    step(&mut winner, json!({"value":true}));
    assert_eq!(
        step(&mut winner, json!({"value":true}))["execute"],
        json!([action])
    );
}
