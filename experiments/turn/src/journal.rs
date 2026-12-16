use super::{has_text, Call, Journal, Kind, Phase, Turn};
use serde_json::{json, Value};

pub(super) struct Operation {
    pub id: String,
    pub question: String,
}

impl Turn {
    pub(super) fn record(&self, call: &Call, state: &str) -> Value {
        match &self.operation {
            Some(op) => json!({"operation":op.id,"question":op.question,"state":state,"call":call}),
            None => json!(call),
        }
    }

    pub(super) fn recover(&mut self, journal: Journal) -> Value {
        self.phase = Phase::End;
        let saved = journal.saved;
        let conflict = json!({"stop":"thread_conflict"});
        if saved["question"] != journal.question || !saved["call"].is_object() {
            return conflict;
        }
        let Ok(call) = serde_json::from_value::<Call>(saved["call"].clone()) else {
            return conflict;
        };
        if !self.catalog.iter().any(|tool| {
            tool.kind == Kind::Action && tool.name == call.name && tool.accepts(&call.args)
        }) {
            return conflict;
        }
        if self.operation.is_some() {
            if saved == self.record(&call, "pending") {
                if self.usage.exhausted() {
                    return json!({"stop":"budget_exceeded"});
                }
                let request = json!({"approve":call});
                self.phase = Phase::Approve(call);
                return request;
            }
            if saved != self.record(&call, "claimed") {
                return conflict;
            }
        } else if saved.get("state").is_some() || saved.get("operation").is_some() {
            return conflict;
        }
        self.phase = Phase::Reconcile;
        json!({"reconcile":call})
    }

    pub(super) fn bind(&mut self, id: String, journal: &Journal) -> Result<(), &'static str> {
        if !has_text(&id) || !has_text(&journal.question) {
            return Err("invalid operation");
        }
        self.operation = Some(Operation {
            id,
            question: journal.question.clone(),
        });
        Ok(())
    }
}
