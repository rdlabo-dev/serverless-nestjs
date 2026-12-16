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
