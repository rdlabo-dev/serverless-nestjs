use super::*;
use crate::tool::parameters;

fn step(turn: &mut Turn, request: Value) -> Value {
    serde_json::from_str(&turn.step_json(&request.to_string()).unwrap()).unwrap()
}

fn inventory() -> Turn {
    let schema = parameters(&[("sku", "string")]);
    start(
        5,
        &json!([
          {"name":"stock","kind":"read","parameters":schema},
          {"name":"reserve","kind":"action","parameters":schema}
        ])
        .to_string(),
    )
    .unwrap()
}

fn historical_inventory() -> Turn {
    let mut turn = inventory();
    turn.review_answers = true;
    turn
}

#[test]
fn ordinary_reply_completes_without_a_review_request() {
    let mut turn = inventory();
    turn.advance(Value::Null).unwrap();
    assert_eq!(
        turn.advance(json!({"text":"Hello"})).unwrap(),
        json!({"complete":"Hello"})
    );
}

#[test]
fn undeclared_write_target_blocks_the_batch_but_scalar_errors_can_retry() {
    let mut turn = inventory();
    turn.advance(Value::Null).unwrap();
    let retry = turn
        .advance(json!({"calls":[{"name":"reserve","args":{"sku":42}}]}))
        .unwrap();
    assert_eq!(retry["generate"]["tools"], json!(["stock", "reserve"]));
    let call = json!({"name":"reserve","args":{"sku":"red"}});
    let next = turn
        .advance(json!({"calls":[call,{"name":"reserve","args":{"sku":"red","store":"B"}}]}))
        .unwrap();
    assert_eq!(next["generate"]["required"], "ask_user");
    assert_eq!(next["generate"]["tools"], json!([]));
    assert!(turn.advance(json!({"calls":[call]})).is_err());
}

#[test]
fn undeclared_target_keeps_question_review_on_text_only_transports() {
    let mut turn = historical_inventory();
    turn.advance(Value::Null).unwrap();
    turn.advance(json!({"calls":[{"name":"reserve","args":{"sku":"red","store":"B"}}]}))
        .unwrap();
    for _ in 0..2 {
        let review = turn.advance(json!({"text":"Which store?"})).unwrap();
        assert_eq!(review["rubric"], PROMPTS.rubric("question", false));
        let next = turn.advance(json!("retry")).unwrap();
        assert_eq!(next["generate"]["required"], "ask_user");
        assert_eq!(next["generate"]["tools"], json!([]));
    }
}

#[test]
fn reply_only_survives_retries_and_cannot_reopen_tools() {
    for verdict in ["clarify", "blocked"] {
        let mut turn = historical_inventory();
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
        let mut turn = historical_inventory();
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
    let duplicate = json!([
        {"name":"stock","kind":"read","parameters":parameters(&[])},
        {"name":"stock","kind":"action","parameters":parameters(&[])}
    ]);
    assert_eq!(
        start(1, &duplicate.to_string()).err(),
        Some("empty or duplicate tool name")
    );
    let mut turn = inventory();
    turn.advance(Value::Null).unwrap();
    assert!(
        turn.advance(json!({"calls":[["stock", {"sku":"red"}]]}))
            .is_err()
    );
}

#[test]
fn reject_mixed_or_duplicate_batches_before_review() {
    for name in ["reserve", "stock"] {
        let schema = parameters(&[("sku", "string"), ("qty", "integer")]);
        let mut turn = start(
            5,
            &json!([
              {"name":"stock","kind":"read","parameters":schema},
              {"name":"reserve","kind":"action","parameters":schema}
            ])
            .to_string(),
        )
        .unwrap();
        turn.set_limits(None, Some(2)).unwrap();
        turn.advance(Value::Null).unwrap();
        let batch = json!({"calls":[{"name":"stock","args":{"sku":"red","qty":2}},
                                    {"name":name,"args":{"qty":2,"sku":"red"}}]});
        let retry = turn.advance(batch).unwrap();
        let reason = if name == "reserve" {
            "multiple_calls"
        } else {
            "duplicate_call"
        };
        assert_eq!(retry["rejection"], reason);
        assert!(retry.get("generate").is_some());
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
    assert_eq!(stop["usage"]["totalTokens"], 10);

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
    let mut turn = historical_inventory();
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
            let mut turn = historical_inventory();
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
        let mut turn = historical_inventory();
        turn.advance(Value::Null).unwrap();
        let text = json!({"text":"Which day?"});
        let first = turn.advance(text.clone()).unwrap();
        turn.advance(json!(reason)).unwrap();
        turn.advance(text.clone()).unwrap();
        turn.advance(json!("retry")).unwrap();
        let expected = if reason == "clarify" {
            json!(PROMPTS.rubric("question", false))
        } else {
            first["rubric"].clone()
        };
        assert_eq!(turn.advance(text).unwrap()["rubric"], expected);
    }
}

#[test]
fn closed_shapes_apply_to_approval_recovery_and_reject_unsupported_catalogs() {
    let line = json!({"type":"object", "additionalProperties":false, "required":["sku"],
        "properties":{"sku":{"type":"string","enum":["red","blue"]},"note":{"type":["string","null"]}}});
    fn catalog(item: Value) -> String {
        json!([{"name":"reserve","kind":"action","parameters":{
            "type":"object","additionalProperties":false,"required":["lines"],
            "properties":{"lines":{"type":"array","items":item}}
        }}])
        .to_string()
    }
    for invalid in [
        json!({"type":"object","properties":{}}),
        json!({"type":"object","properties":{},"additionalProperties":false,"required":["missing"]}),
        json!({"type":"array"}),
        json!({"anyOf":[{"type":"integer"},{"type":"null"}],"minimum":1}),
        json!({"type":"string","enum":[false]}),
        json!({"anyOf":[]}),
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
            budget_scope: None,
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
        &json!([{"name":"list","kind":"read","parameters":parameters(&[("cursor","string"),("sku","string")])}]).to_string(),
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
    for stage in ["generation", "review"] {
        assert_eq!(next["generate"]["view"][stage], json!({"1":null,"2":null}));
    }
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
    fn start_request(saved: Value) -> Value {
        json!({"value":null, "journal":{
        "question":"Reserve", "saved":saved}, "operation":"order-1"})
    }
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
    let mut unverified = pending.clone();
    unverified["state"] = json!("completed");
    assert_eq!(
        step(&mut inventory(), start_request(unverified))["stop"],
        "thread_conflict"
    );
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
    for (status, field, expected) in [
        ("completed", "complete", "Reserved"),
        ("not_executed", "stop", "not_executed"),
        ("unknown", "stop", "thread_conflict"),
        ("constructor", "stop", "thread_conflict"),
    ] {
        let mut recovered = inventory();
        assert_eq!(
            step(&mut recovered, start_request(claim.clone()))["reconcile"],
            action
        );
        let reply = step(
            &mut recovered,
            json!({"value":{"status":status,"text":"Reserved"}}),
        );
        assert_eq!(reply[field], expected);
        assert!(reply.get("execute").is_none() && reply.get("generate").is_none());
    }
    let mut winner = inventory();
    step(&mut winner, start_request(pending));
    step(&mut winner, json!({"value":true}));
    assert_eq!(
        step(&mut winner, json!({"value":true}))["execute"],
        json!([action])
    );
}

#[test]
fn budget_scope_binds_pending_and_claimed_operations() {
    fn begin(saved: Value, scope: Option<&str>) -> Value {
        let mut journal = json!({"question":"Reserve","saved":saved});
        if let Some(scope) = scope {
            journal["budgetScope"] = json!(scope);
        }
        json!({"value":null, "journal":journal, "operation":"order-1"})
    }
    let mut turn = inventory();
    step(&mut turn, begin(Value::Null, Some("shop")));
    let call = json!({"name":"reserve","args":{"sku":"red"}});
    step(&mut turn, json!({"value":{"calls":[call]}}));
    step(&mut turn, json!({"value":"accept"}));
    let pending = step(&mut turn, json!({"value":false}))["pending"].clone();
    let mut resumed = inventory();
    let request = step(&mut resumed, begin(pending.clone(), Some("shop")));
    assert_eq!(request["approve"], call);
    let claim = step(&mut resumed, json!({"value":true}))["claim"].clone();
    for saved in [pending, claim] {
        assert_eq!(saved["budgetScope"], "shop");
        for scope in [None, Some("other")] {
            let result = step(&mut inventory(), begin(saved.clone(), scope));
            assert_eq!(result["stop"], "thread_conflict");
        }
    }
}

#[test]
fn generation_and_review_have_independent_projection_plans() {
    let mut t = inventory();
    t.advance(Value::Null).unwrap();
    let mut next = Value::Null;
    for (sku, output) in [("red", "x".repeat(17000)), ("blue", "y".repeat(400))] {
        t.advance(json!({"calls":[{"name":"stock","args":{"sku":sku}}]}))
            .unwrap();
        t.advance(json!("accept")).unwrap();
        next = t.advance(json!([output])).unwrap();
    }
    let view = &next["generate"]["view"];
    assert_eq!(view["review"]["0"]["originalBytes"], 17002);
    assert_eq!(view["generation"], view["review"]);
    let retry = t.failure(json!({"reason":"context_length_exceeded","replaySafe":true}));
    let retry = &retry["generate"]["view"];
    assert_eq!(retry["generation"]["1"]["originalBytes"], 402);
    assert_eq!(retry["generation"]["0"], view["review"]["0"]);
    assert_eq!(retry["review"], view["review"]);
    assert_eq!(retry["review"].get("1"), Some(&Value::Null));
}

#[test]
fn configured_limits_are_applied_before_the_first_request() {
    let mut t =
        Turn::configured(r#"{"maxSteps":3,"maxTokens":5,"maxParallelReads":1}"#, "[]").unwrap();
    let next: Value = serde_json::from_str(&t.step_json(r#"{"value":null}"#).unwrap()).unwrap();
    assert_eq!(next["generate"]["maxParallelReads"], 1);
    let stop = t
        .step_json(r#"{"value":{"text":"ok"},"tokens":5}"#)
        .unwrap();
    assert!(stop.contains("budget_exceeded"));
    for limits in [
        r#"{"maxSteps":4294967296}"#,
        r#"{"maxSteps":1,"maxTokens":9007199254740992}"#,
        r#"{"maxSteps":1,"maxParallelReads":0}"#,
        r#"{"maxSteps":1,"maxParallelReads":9007199254740992}"#,
    ] {
        assert_eq!(Turn::configured(limits, "[]").err(), Some("invalid_limit"));
    }
}

#[test]
fn a_start_receipt_cannot_expand_the_configured_read_limit() {
    let catalog =
        &json!([{"name":"stock","kind":"read","parameters":parameters(&[("sku","string")])}])
            .to_string();
    let mut turn = Turn::configured(r#"{"maxSteps":3}"#, catalog).unwrap();
    let request = turn
        .step_json(r#"{"value":null,"maxParallelReads":2}"#)
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&request).unwrap()["generate"]["maxParallelReads"],
        1
    );
    let pair = json!({"value":{"calls":[
        {"name":"stock","args":{"sku":"red"}},
        {"name":"stock","args":{"sku":"blue"}}
    ]}});
    let result = turn.step_json(&pair.to_string()).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&result).unwrap()["rejection"],
        "multiple_calls"
    );
}

#[test]
fn classification_needs_a_generation_and_token_capacity() {
    for (steps, tokens, allowed) in [(0, 1, false), (1, 0, false), (1, 1, true)] {
        let mut turn = start(steps, "[]").unwrap();
        turn.set_limits(Some(tokens), None).unwrap();
        assert_eq!(turn.can_classify(), allowed);
        turn.step_json(r#"{"value":null}"#).unwrap();
        assert!(!turn.can_classify());
    }
}

#[test]
fn completed_reads_reject_the_entire_batch_until_steering() {
    let mut turn = inventory();
    turn.set_limits(None, Some(2)).unwrap();
    let red = json!({"name":"stock","args":{"sku":"red"}});
    let blue = json!({"name":"stock","args":{"sku":"blue"}});
    turn.advance(Value::Null).unwrap();
    turn.advance(json!({"calls":[red]})).unwrap();
    turn.advance(json!("accept")).unwrap();
    turn.advance(json!([12])).unwrap();
    for calls in [json!([red]), json!([blue, red])] {
        let next = turn.advance(json!({"calls":calls})).unwrap();
        assert_eq!(next["rejection"], "completed_read");
        assert!(next.get("review").is_none());
    }
    turn.redirect("check again".into()).unwrap();
    assert_eq!(turn.advance(json!({"calls":[red]})).unwrap()["review"], red);
}

#[test]
fn retry_preserves_the_required_read_after_a_lookup() {
    for (partial, verdict) in [(false, "lookup"), (true, "retry")] {
        let mut turn = historical_inventory();
        turn.flow.remaining = if partial { 5 } else { 4 };
        turn.advance(Value::Null).unwrap();
        if partial {
            turn.advance(json!({"calls":[{"name":"stock","args":{"sku":"red"}}]}))
                .unwrap();
            turn.advance(json!("accept")).unwrap();
            turn.advance(json!([12])).unwrap();
        }
        turn.advance(json!({"text":"guess"})).unwrap();
        turn.advance(json!(verdict)).unwrap();
        turn.advance(json!({"calls":[{"name":"stock","args":{"sku":"blue"}}]}))
            .unwrap();
        let next = turn.advance(json!("retry")).unwrap();
        assert_eq!(next["generate"]["replies"], false);
        assert_eq!(next["generate"]["tools"], json!(["stock"]));
        let last = turn.advance(json!({"text":"12"})).unwrap();
        assert_eq!(last["generate"]["required"], "explain_blocker");
        assert_eq!(last["generate"]["tools"], json!([]));
        let review = turn
            .advance(json!({"text":"Cannot verify stock", "reply":"limitation"}))
            .unwrap();
        assert_eq!(review["review"]["text"], "Cannot verify stock");
        assert_eq!(
            turn.advance(json!("retry")).unwrap(),
            json!({"stop":"max_steps"})
        );
    }
}

#[test]
fn only_machine_signals_authorize_a_bounded_generation_retry() {
    for (mut failure, reason, expected) in [
        (
            json!({"status":401,"code":"server_error"}),
            Some("authentication"),
            None,
        ),
        (json!({"status":403}), Some("authentication"), None),
        (json!({"status":400}), Some("invalid_request"), None),
        (json!({"status":422}), Some("invalid_request"), None),
        (json!({"status":429}), Some("rate_limit"), None),
        (
            json!({"status":429,"retryAfterMs":1000}),
            Some("rate_limit"),
            Some(1000),
        ),
        (
            json!({"code":"rate_limit_exceeded","retryAfterMs":1001}),
            Some("rate_limit"),
            None,
        ),
        (json!({"status":503}), Some("transient"), Some(100)),
        (
            json!({"code":"ECONNRESET","retryAfterMs":0}),
            Some("transient"),
            Some(0),
        ),
        (
            json!({"code":"ETIMEDOUT","retryAfterMs":-1}),
            Some("transient"),
            None,
        ),
        (
            json!({"code":"server_error","retryAfterMs":0.1}),
            Some("transient"),
            None,
        ),
        (
            json!({"code":"invalid_api_key","status":502}),
            Some("authentication"),
            None,
        ),
        (json!({"message":"retry server_error"}), None, None),
        (
            json!({"reason":"context_length_exceeded"}),
            Some("context_length_exceeded"),
            None,
        ),
        (
            json!({"reason":"transient","replaySafe":false}),
            Some("transient"),
            None,
        ),
    ] {
        assert_eq!(failure::reason(&failure), reason, "{failure}");
        if failure["replaySafe"].is_null() {
            failure["replaySafe"] = json!(true);
        }
        let mut turn = inventory();
        turn.step_json(r#"{"value":null}"#).unwrap();
        let receipt = json!({"value":null,"failure":failure,"tokens":1}).to_string();
        let mut next: Value = serde_json::from_str(&turn.step_json(&receipt).unwrap()).unwrap();
        if let Some(ms) = expected {
            assert_eq!(next["generate"]["delayMs"], ms, "{failure}");
            next = serde_json::from_str(&turn.step_json(&receipt).unwrap()).unwrap();
        }
        assert_eq!(next["stop"], "unavailable", "{failure}");
        assert_eq!(
            next["usage"]["totalTokens"],
            if expected.is_some() { 2 } else { 1 }
        );
    }
}

#[test]
fn reservation_contract() {
    let schema = json!({"type":"object","properties":{"day":{"type":"string"},"guests":{"type":"integer"}},"required":["day","guests"],"additionalProperties":false});
    let catalog = |version: &str| {
        json!([{"name":"reserve","kind":"action","contractVersion":version,"parameters":schema}])
            .to_string()
    };
    let call = json!({"name":"reserve","args":{"day":"2026-12-17","guests":3}});
    let begin = |saved: Value| json!({"value":null,"operation":"booking-1","journal":{"question":"2 to 3","saved":saved}});
    let mut missing = start(4, &catalog("v1")).unwrap();
    missing.advance(Value::Null).unwrap();
    assert_eq!(
        missing.advance(json!({"calls":[call]})).unwrap_err(),
        "missing operation"
    );
    let mut t = start(4, &catalog("v1")).unwrap();
    step(&mut t, begin(Value::Null));
    assert_eq!(
        step(&mut t, json!({"value":{"calls":[call]}}))["review"],
        call
    );
    let preview = step(&mut t, json!({"value":"accept"}));
    assert_eq!(preview["preview"], call);
    assert!(preview.get("execute").is_none() && preview.get("approve").is_none());
    let diff = json!({"revision":"r1","summary":"Change guests","changes":{"guests":{"before":2,"after":3}}});
    let approval = step(&mut t, json!({"value":diff}));
    assert_eq!(approval["approve"], call);
    assert_eq!(approval["previewResult"], diff);
    let pending = step(&mut t, json!({"value":false}))["pending"].clone();
    assert_eq!(pending["call"], call);
    assert_eq!(pending["contractVersion"], "v1");
    for state in ["pending", "claimed"] {
        let mut old = pending.clone();
        old["state"] = json!(state);
        old.as_object_mut().unwrap().remove("previewResult");
        assert_eq!(
            step(&mut start(4, &catalog("v1")).unwrap(), begin(old.clone()))["stop"],
            "thread_conflict"
        );
        old["previewResult"] = diff.clone();
        old["previewResult"]
            .as_object_mut()
            .unwrap()
            .remove("revision");
        assert_eq!(
            step(&mut start(4, &catalog("v1")).unwrap(), begin(old))["stop"],
            "thread_conflict"
        );
    }
    let mut invalid = pending.clone();
    invalid["call"]["args"]["guests"] = json!("3");
    assert_eq!(
        step(&mut start(4, &catalog("v1")).unwrap(), begin(invalid))["stop"],
        "thread_conflict"
    );
    assert_eq!(
        step(
            &mut start(4, &catalog("v2")).unwrap(),
            begin(pending.clone())
        )["stop"],
        "thread_conflict"
    );
    // A reordered warning list must replace the pending display before approval.
    let mut saved = pending.clone();
    saved["previewResult"]["warnings"] = json!(["a", "b"]);
    let mut reordered = diff.clone();
    reordered["warnings"] = json!(["b", "a"]);
    let mut turn = start(4, &catalog("v1")).unwrap();
    assert_eq!(step(&mut turn, begin(saved))["preview"], call);
    let renewed = step(&mut turn, json!({"value":reordered}));
    assert_eq!(renewed["stop"], "confirmation_required");
    assert_eq!(renewed["pending"]["previewResult"], reordered);

    let resume = || {
        let mut t = start(4, &catalog("v1")).unwrap();
        assert_eq!(step(&mut t, begin(pending.clone()))["preview"], call);
        assert_eq!(step(&mut t, json!({"value":diff}))["previewResult"], diff);
        t
    };
    let consent = json!({"approved":pending,"authorized":true,"valid":true,"revision":"r1"});
    for (field, value) in [
        ("authorized", json!(false)),
        ("valid", json!(false)),
        ("revision", json!("r2")),
        ("approved", json!(false)),
    ] {
        let mut stale = consent.clone();
        stale[field] = value;
        assert!(
            step(&mut resume(), json!({"value":stale}))
                .get("stop")
                .is_some()
        );
    }
    let mut missing_revision = consent.clone();
    missing_revision.as_object_mut().unwrap().remove("revision");
    assert_eq!(
        step(&mut resume(), json!({"value":missing_revision}))["stop"],
        "confirmation_required"
    );
    let mut t = resume();
    let claim = step(&mut t, json!({"value":consent}))["claim"].clone();
    assert_eq!(claim["call"], call);
    let mut changed = consent.clone();
    changed["approved"]["call"]["args"]["guests"] = json!(4);
    assert_eq!(
        step(&mut resume(), json!({"value":changed}))["stop"],
        "confirmation_required"
    );
    for invalid in [
        json!(true),
        json!({"claimed":claim,"authorized":true,"valid":true}),
        json!({"claimed":claim,"authorized":false,"valid":true,"revision":"r1"}),
        json!({"claimed":claim,"authorized":true,"valid":true,"revision":"r2"}),
    ] {
        let mut stale = resume();
        step(&mut stale, json!({"value":consent}));
        assert_eq!(
            step(&mut stale, json!({"value":invalid}))["stop"],
            "thread_conflict"
        );
    }
    let mut guests = 2;
    let mut updates = 0;
    let execute = step(
        &mut t,
        json!({"value":{"claimed":claim,"authorized":true,"valid":true,"revision":"r1"}}),
    );
    for operation in execute["execute"].as_array().unwrap() {
        assert_eq!(operation, &call);
        guests = operation["args"]["guests"].as_u64().unwrap();
        updates += 1;
    }
    assert_eq!(guests, 3);
    let mut recovered = start(4, &catalog("v1")).unwrap();
    let result = step(&mut recovered, begin(claim));
    assert_eq!(result["reconcile"], call);
    updates += result["execute"].as_array().map_or(0, Vec::len);
    assert_eq!(updates, 1);
}

#[test]
fn accepted_proposal_completes_without_dispatch() {
    let mut turn = start(
        2,
        &json!([{"name":"suggest","kind":"proposal","parameters":parameters(&[])}]).to_string(),
    )
    .unwrap();
    turn.events = Some(Default::default());
    let mut result = Value::Null;
    for value in [
        Value::Null,
        json!({"calls":[{"name":"suggest","args":{}}]}),
        json!("accept"),
    ] {
        result =
            serde_json::from_str(&turn.step_json(&json!({"value":value}).to_string()).unwrap())
                .unwrap();
        assert!(result.get("execute").is_none() && result.get("approve").is_none());
        assert!(
            !result["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["type"] == "tool.started")
        );
    }
    assert_eq!(result["stop"], "proposal");
    let end = result["events"].as_array().unwrap().last().unwrap();
    assert_eq!(end["type"], "run.completed");
    assert_eq!(end["status"], "completed");
}

#[test]
fn approval_replay_revalidates_before_claim_and_checks_version_at_commit() {
    let data: Value = serde_json::from_str(include_str!(
        "../../test/fixtures/tool-contract/approval.v1.json"
    ))
    .unwrap();
    let catalog = json!([{
        "name":data["tool"],"kind":"action","contractVersion":"1",
        "parameters":data["parameters"]
    }])
    .to_string();
    let call = json!({"name":data["tool"],"args":data["input"]});
    let pending = json!({"operation":"op","question":"book","state":"pending","contractVersion":"1",
        "call":call,"previewResult":data["initialPreview"]});
    for case in data["cases"].as_array().unwrap() {
        let mut turn = start(2, &catalog).unwrap();
        let request = step(
            &mut turn,
            json!({"value":null,"operation":"op","journal":{"question":"book","saved":pending}}),
        );
        assert_eq!(request["preview"], call, "{}", case["id"]);
        let mut result = step(&mut turn, json!({"value":case["resumedPreview"]}));
        let mut executions = 0;
        let mut writes = 0;
        if result.get("approve").is_some() {
            assert_eq!(result["pending"], pending);
            let revision = &data["initialPreview"]["revision"];
            let claim = step(
                &mut turn,
                json!({"value":{"approved":pending,"valid":true,"authorized":true,"revision":revision}}),
            );
            let dispatch = step(
                &mut turn,
                json!({"value":{"claimed":claim["claim"],"valid":true,"authorized":true,"revision":revision}}),
            );
            assert_eq!(dispatch["execute"], json!([call]));
            assert_eq!(dispatch["expectedVersion"], *revision);
            executions += 1;
            let actual = case.get("versionAtWrite").unwrap_or(revision);
            let response = if dispatch["expectedVersion"] == *actual {
                writes += 1;
                json!(["updated"])
            } else {
                json!({"status":"version_conflict"})
            };
            result = step(&mut turn, json!({"value":response}));
        } else {
            assert_eq!(result["pending"]["previewResult"], case["resumedPreview"]);
            assert!(result.get("execute").is_none() && result.get("claim").is_none());
        }
        assert_eq!(
            case["expected"],
            json!({"executionCount":executions,"writeCount":writes,
            "requiresNewApproval":result["stop"]=="confirmation_required"}),
            "{}",
            case["id"]
        );
    }
}

#[test]
fn preview_contract_checks_shape_and_compact_utf8_size() {
    let preview = json!({"revision":"r1","summary":"Book","changes":{"fee":{"before":null},"add":{"after":[1,2]}},"warnings":["a","b"]});
    assert!(journal::valid_preview(&preview));
    for (key, value) in [
        ("revision", json!(" ")),
        ("summary", json!("\n")),
        ("changes", json!([])),
        ("changes", json!({"fee":{}})),
        ("changes", json!({"fee":{"before":1,"extra":2}})),
        ("warnings", json!(null)),
        ("warnings", json!([false])),
        ("unknown", json!(true)),
    ] {
        let mut invalid = preview.clone();
        invalid[key] = value;
        assert!(!journal::valid_preview(&invalid), "{invalid}");
    }
    let mut exact = preview.clone();
    let padding = 16 * 1024 - preview.to_string().len();
    exact["summary"] = json!(format!("Book€{}", "x".repeat(padding - 3)));
    assert!(journal::valid_preview(&exact));
    exact["summary"] = json!(format!("Book€{}", "x".repeat(padding - 2)));
    assert!(!journal::valid_preview(&exact));
}

#[test]
fn draft_repair_reserves_the_last_step_for_a_reviewed_limitation() {
    for (verdict, steps) in [("retry", 5), ("retry", 6), ("lookup", 5)] {
        let mut turn = historical_inventory();
        turn.flow.remaining = steps;
        let red = json!({"name":"stock","args":{"sku":"red"}});
        turn.advance(Value::Null).unwrap();
        turn.advance(json!({"calls":[red]})).unwrap();
        turn.advance(json!("accept")).unwrap();
        turn.advance(json!([12])).unwrap();
        turn.advance(json!({"text":"wrong"})).unwrap();
        let next = turn.advance(json!(verdict)).unwrap();
        assert_eq!(next["generate"]["tools"], json!(["stock"]));
        let next = turn.advance(json!({"calls":[red]})).unwrap();
        assert_eq!(next["rejection"], "completed_read");
        let draft = verdict == "retry";
        assert_eq!(next["generate"]["replies"], draft);
        let tools = if draft { json!([]) } else { json!(["stock"]) };
        assert_eq!(next["generate"]["tools"], tools);
        if draft {
            let reviewed = turn.advance(json!({"text":"12"})).unwrap();
            assert_eq!(reviewed["review"]["text"], "12");
            let lookup = turn.advance(json!("lookup")).unwrap();
            if steps == 5 {
                assert_eq!(lookup["generate"]["tools"], json!([]));
                assert_eq!(lookup["generate"]["required"], "explain_blocker");
            } else {
                assert_eq!(lookup["generate"]["tools"], json!(["stock"]));
                assert_eq!(lookup["generate"]["replies"], false);
            }
        }
    }
}

#[test]
fn mixed_repair_preserves_missing_reads_and_redirect_resets_the_draft() {
    let mut flow = Flow::new(5, 0);
    flow.observe([1]);
    flow.transition(Event::Retry(None, true));
    let mut repeated = vec![];
    flow.check_calls(&[1, 2], |i| repeated.push(i));
    assert_eq!(repeated, [0]);
    assert_eq!(flow.scope, Access::Reads);
    flow.check_calls(&[1], |_| {});
    assert_eq!(flow.scope, Access::Draft);
    flow.redirect();
    assert_eq!(flow.scope, Access::All);
    assert!(flow.check_calls(&[1], |_| {}).is_none());
}

#[test]
fn repeated_read_after_a_required_lookup_can_draft_before_any_answer_review() {
    let mut flow = Flow::new(5, 0);
    flow.transition(Event::Lookup);
    flow.observe([1]);
    assert_eq!(flow.scope, Access::Reads);
    flow.check_calls(&[1], |_| {});
    assert_eq!(flow.scope, Access::Draft);
    flow.transition(Event::Lookup);
    assert_eq!(flow.scope, Access::Lookup);
    flow.check_calls(&[1], |_| {});
    assert_eq!(flow.scope, Access::Lookup);
}

#[test]
fn retrying_the_same_operation_twice_requires_a_reviewed_question() {
    let mut turn = historical_inventory();
    turn.advance(Value::Null).unwrap();
    for sku in ["red", "blue", "blue"] {
        let call = json!({"name":"reserve","args":{"sku":sku}});
        let review = turn.advance(json!({"calls":[call]})).unwrap();
        assert_eq!(review["review"], call);
        turn.advance(json!("retry")).unwrap();
    }
    assert_eq!(turn.flow.scope, Access::Answer);
    let request = turn.advance(json!({"text":"Which one?"})).unwrap();
    assert_eq!(request["rubric"], PROMPTS.rubric("question", false));
    assert_eq!(
        turn.advance(json!("accept")).unwrap()["complete"],
        "Which one?"
    );
}

#[test]
fn new_evidence_or_steering_allows_a_fresh_review() {
    let mut flow = Flow::new(5, 0);
    assert!(!flow.repeated_retry(Some(1)));
    flow.observe([2]);
    assert!(!flow.repeated_retry(Some(1)));
    flow.redirect();
    assert!(!flow.repeated_retry(Some(1)));
    assert!(!flow.repeated_retry(None));
    assert!(!flow.repeated_retry(Some(1)));
    assert!(flow.rejected.is_empty());
}

#[test]
fn latest_clarification_takes_precedence_over_an_older_argument_rejection() {
    let mut turn = historical_inventory();
    turn.advance(Value::Null).unwrap();
    for (sku, verdict) in [("red", "arguments"), ("blue", "clarify")] {
        turn.advance(json!({"calls":[{"name":"reserve","args":{"sku":sku}}]}))
            .unwrap();
        turn.advance(json!(verdict)).unwrap();
    }
    let request = turn.advance(json!({"text":"Which one?"})).unwrap();
    assert_eq!(request["rubric"], PROMPTS.rubric("question", false));
}

#[test]
fn cached_charge_and_reported_cost_fill_the_last_fraction_of_a_budget() {
    let mut turn = start(3, "[]").unwrap();
    let policy = json!({"tokenLimit":100,"reserveTokens":10,"costLimit":0.3,"reserveCost":0.1});
    fn transact(turn: &Turn, request: Value) -> Value {
        serde_json::from_str(&turn.transact(&request.to_string()).unwrap()).unwrap()
    }
    let held = transact(&turn, json!({"id":"first","policy":policy}));
    // One ordinary and one cached input cost exactly 0.1 together.
    let rate = json!({"input":75000,"cachedInput":25000,"output":1});
    turn.usage
        .record(
            "generate",
            Some(2),
            &json!({"inputTokens":2,"cachedInputTokens":1,"outputTokens":0,"rate":rate}),
        )
        .unwrap();
    turn.usage
        .record(
            "review",
            Some(1),
            &json!({"inputTokens":1,"outputTokens":0,"rate":rate,"cost":"0.1"}),
        )
        .unwrap();
    let settled = transact(&turn, json!({"id":"first","account":held["account"]}));
    assert_eq!(settled["account"]["usd"], "0.2");
    let last = transact(
        &turn,
        json!({"id":"last","policy":policy,"account":settled["account"]}),
    );
    assert_eq!(last["granted"], true);
    let extra = transact(
        &turn,
        json!({"id":"extra","policy":policy,"account":last["account"]}),
    );
    assert_eq!(extra["granted"], false);
}

#[test]
fn three_reads_require_explicit_capacity() {
    let catalog =
        &json!([{"name":"stock","kind":"read","parameters":parameters(&[("sku","string")])}])
            .to_string();
    let mut turn = Turn::configured(r#"{"maxSteps":3,"maxParallelReads":3}"#, catalog).unwrap();
    assert_eq!(
        turn.advance(Value::Null).unwrap()["generate"]["maxParallelReads"],
        3
    );
    let calls = ["red", "blue", "white"].map(|sku| json!({"name":"stock","args":{"sku":sku}}));
    let next = turn.advance(json!({"calls":calls})).unwrap();
    assert!(next.get("review").is_some(), "{next}");
}

#[test]
fn default_and_explicit_step_caps_close_rejected_turns_identically() {
    for (config, count) in [
        (r#"{}"#, 5),
        (r#"{"maxSteps":2}"#, 2),
        (r#"{"maxSteps":0}"#, 0),
    ] {
        let mut turn = Turn::configured(config, "[]").unwrap();
        let mut next = step(&mut turn, json!({"value":null}));
        for _ in 0..count {
            assert!(next.get("generate").is_some());
            next = step(&mut turn, json!({"value":null,"rejection":"invalid_call"}));
        }
        assert_eq!(next["stop"], "max_steps");
        assert_eq!(next["errorCode"], "exhausted");
        assert!(turn.step_json(r#"{"value":null}"#).is_err());
    }
}

#[test]
fn clarification_changes_the_next_text_review() {
    let mut turn = historical_inventory();
    turn.advance(Value::Null).unwrap();
    turn.advance(json!({"text":"There are 12."})).unwrap();
    turn.advance(json!("clarify")).unwrap();
    let next = turn.advance(json!({"text":"Which bottle?"})).unwrap();
    let rubric: Value = serde_json::from_str(next["rubric"].as_str().unwrap()).unwrap();
    assert!(rubric["criteria"].get("clarify").is_none());
    assert!(rubric["criteria"]["retry"].is_string());
}

#[test]
fn only_unexecuted_reads_get_resubmission_guidance() {
    for name in ["stock", "reserve"] {
        for verdict in ["lookup", "retry"] {
            let mut turn = inventory();
            turn.advance(Value::Null).unwrap();
            turn.advance(json!({"calls":[{"name":name,"args":{"sku":"red"}}]}))
                .unwrap();
            let next = turn.advance(json!(verdict)).unwrap();
            assert_eq!(
                next["generate"]["system"]
                    .to_string()
                    .contains("not executed"),
                name == "stock"
            );
        }
    }
}
