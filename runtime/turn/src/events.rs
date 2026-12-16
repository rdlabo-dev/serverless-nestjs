// Private metadata stream. The host owns timestamps, tracing IDs and delivery.
// A stage or read batch completes before the next starts, in dispatch order.
use super::{Kind, Phase, Turn};
use serde_json::{json, Value};

#[derive(Default)]
pub struct Events {
    sequence: u64,
    pending: Vec<Value>,
    ended: bool,
}

impl Events {
    fn stamp(&mut self, mut event: Value) -> Value {
        self.sequence += 1;
        event["sequence"] = json!(self.sequence);
        event
    }

    pub fn transition(&mut self, request: &mut Value, failed: bool) {
        let mut events = vec![];
        if self.sequence == 0 {
            events.push(self.stamp(json!({"type":"run.started"})));
        }
        self.complete(&mut events, if failed { "failed" } else { "completed" });
        if request.get("generate").is_some() || request.get("review").is_some() {
            let stage = if request.get("generate").is_some() {
                "generate"
            } else {
                "review"
            };
            let id = self.sequence + 1;
            events.push(self.stamp(json!({"type":"stage.started","stage":stage,"stepId":id})));
            self.pending
                .push(json!({"type":"stage.completed","stage":stage,"stepId":id}));
        } else if let Some(calls) = request["execute"].as_array() {
            for call in calls {
                let id = self.sequence + 1;
                events.push(
                    self.stamp(json!({"type":"tool.started","name":call["name"],"stepId":id})),
                );
                self.pending
                    .push(json!({"type":"tool.completed","name":call["name"],"stepId":id}));
            }
        }
        if request.get("stop").is_some() || request.get("complete").is_some() {
            let status = if request.get("complete").is_some() || request["stop"] == "proposal" {
                "completed"
            } else {
                "failed"
            };
            events.push(self.stamp(json!({"type":"run.completed","status":status})));
            self.ended = true;
        }
        request["events"] = Value::Array(events);
    }

    fn complete(&mut self, events: &mut Vec<Value>, status: &str) {
        for mut event in std::mem::take(&mut self.pending) {
            event["status"] = json!(status);
            events.push(self.stamp(event));
        }
    }
}

impl Turn {
    pub(super) fn notice(&mut self, id: f64, name: &str) -> Option<String> {
        let events = self.events.as_ref()?;
        if !matches!(self.phase, Phase::Generate)
            || self.required_reply.is_some()
            || events.pending.first()?["stepId"].as_f64()? != id
            || !self
                .flow
                .scope
                .offered(&self.catalog, self.selected())
                .any(|tool| tool.kind == Kind::Read && tool.name == name)
        {
            return None;
        }
        Some(
            self.events
                .as_mut()?
                .stamp(json!({"type":"tool.selected","name":name,"stepId":id}))
                .to_string(),
        )
    }

    pub(super) fn interrupt(&mut self, cancelled: bool) -> String {
        // Settlement follows terminal event delivery. Retain the original
        // provider tier even when cancellation races with a usage report.
        if !matches!(self.phase, Phase::End) {
            self.interrupted_stage = Some(self.stage());
        }
        let write = matches!(self.phase, Phase::Write);
        self.phase = Phase::End;
        let mut out = vec![];
        if let Some(events) = self.events.as_mut().filter(|e| !e.ended) {
            let status = if cancelled { "cancelled" } else { "failed" };
            events.complete(&mut out, if write { "outcome_unknown" } else { status });
            out.push(events.stamp(json!({"type":"run.completed","status":status})));
            events.ended = true;
        }
        Value::Array(out).to_string()
    }
}
