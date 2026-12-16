// All inputs are finite facts. Hosts retain tool names, native arguments, and I/O.
// The npm binding ships the evaluated tables so Workers need no dynamic compilation.
use crate::tool::Kind;
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    All,
    Reads,
    Lookup,
    Required,
    Answer,
    Stop,
}

#[derive(Clone, Copy)]
pub enum Event {
    Accept,
    Observed,
    Redirect,
    Arguments,
    Lookup,
    Clarify,
    Blocked,
    Retry(Option<Kind>, bool),
}

impl Access {
    pub fn next(self, event: Event) -> Self {
        use Access::*;
        use Event::Retry;
        match (self, event) {
            (Stop, _) | (Answer, Event::Lookup) => Stop,
            (_, Event::Redirect) => All,
            (Answer, _) | (_, Event::Clarify | Event::Blocked) => Answer,
            (_, Event::Lookup) => Lookup,
            (_, Event::Arguments) => Required,
            (Required | Lookup, Event::Observed) | (Lookup, Event::Accept) => Reads,
            (Required | Lookup | Reads, Retry(Some(_), _)) | (_, Retry(Some(Kind::Read), true)) => {
                Lookup
            }
            (Required | Lookup, Retry(None, _)) | (_, Retry(None, true)) => Reads,
            _ => self,
        }
    }

    pub fn requires_tool(self) -> bool {
        matches!(self, Self::Lookup | Self::Required)
    }
}

#[derive(Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Batch {
    MultipleCalls,
    InvalidBatch,
    Parallel,
}

pub fn batch(over_limit: bool, reads_only: bool) -> Batch {
    match (over_limit, reads_only) {
        (true, _) => Batch::MultipleCalls,
        (_, false) => Batch::InvalidBatch,
        _ => Batch::Parallel,
    }
}

#[derive(Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Write {
    Confirm,
    Claim,
    Execute,
}

pub fn approval(approved: bool, journaled: bool) -> Write {
    match (approved, journaled) {
        (false, _) => Write::Confirm,
        (true, true) => Write::Claim,
        (true, false) => Write::Execute,
    }
}

pub fn rejection(completed: bool, duplicate: bool) -> Option<&'static str> {
    if duplicate {
        Some("duplicate_call")
    } else if completed {
        Some("completed_read")
    } else {
        None
    }
}

pub fn recover(saved: &str, has_receipt: bool) -> &'static str {
    match saved {
        "pending" => "approve",
        "claimed" => "reconcile",
        "completed" if has_receipt => "acknowledge",
        _ => "conflict",
    }
}

#[cfg(test)]
mod export {
    use super::*;
    use crate::failure;
    use serde_json::{json, Value};

    fn table<T: Copy + Serialize>(keys: &[T], f: impl Fn(T) -> Value) -> Value {
        let mut rows = json!({});
        for &key in keys {
            let name = json!(key);
            rows[name.as_str().unwrap()] = f(key);
        }
        rows
    }

    #[test]
    fn typescript_policy() {
        use Access::*;
        let scopes = [All, Reads, Lookup, Required, Answer, Stop];
        let facts = ["none", "present"];
        let transitions = table(&scopes, |scope| {
            let mut row = json!({
                "accept":scope.next(Event::Accept),
                "observed":scope.next(Event::Observed),
                "redirect":scope.next(Event::Redirect),
                "arguments":scope.next(Event::Arguments),
                "lookup":scope.next(Event::Lookup),
                "clarify":scope.next(Event::Clarify),
                "blocked":scope.next(Event::Blocked),
            });
            for (name, kind) in [
                ("answer", None),
                ("read", Some(Kind::Read)),
                ("action", Some(Kind::Action)),
            ] {
                row["retry"][name] = table(&facts, |evidence| {
                    json!(scope.next(Event::Retry(kind, evidence == "present")))
                });
            }
            row["requiresTool"] = json!(scope.requires_tool());
            row
        });
        let reasons: Vec<_> = failure::SIGNALS.iter().map(|row| row.0).collect();
        let policy = json!({
            "access": transitions,
            "batch": table(&["within","over"], |limit| table(&["reads","mixed"], |kind|
                json!(batch(limit == "over", kind == "reads")))),
            "rejection": table(&["completed","fresh"], |state| table(&["duplicate","distinct"], |pair|
                json!(rejection(state == "completed", pair == "duplicate")))),
            "failures": failure::SIGNALS,
            "maxDelay": failure::MAX_DELAY,
            "retry": table(&reasons, |reason|
                table(&facts, |delay|json!(failure::recovery(reason,delay == "present")))),
        });
        check("../../packages/core/src/loop/policy.ts", policy);
        // The standalone tools entry must stay independent of the agent loop.
        check(
            "../../packages/core/src/tools/write-policy.ts",
            json!({
                "approval": table(&["approved","pending"], |state| table(&["journaled","direct"], |mode|
                    json!(approval(state=="approved", mode=="journaled")))),
                "recover": table(&["pending","claimed","completed","declined","expired","invalidated"], |state| json!(recover(state, true))),
            }),
        );
    }

    fn check(path: &str, policy: Value) {
        let source = format!("// Generated by runtime/turn/src/policy.rs. Run UPDATE_TURN_POLICY=1 cargo test typescript_policy.\nexport default {} as const;\n",
            serde_json::to_string_pretty(&policy).unwrap());
        if std::env::var("UPDATE_TURN_POLICY").as_deref() == Ok("1") {
            std::fs::write(path, &source).unwrap();
        }
        assert_eq!(
            std::fs::read_to_string(path).unwrap_or_default(),
            source,
            "stale TypeScript turn policy"
        );
    }
}
