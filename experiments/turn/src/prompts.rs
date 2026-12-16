use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::LazyLock};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompts {
    language: String,
    completed_read: String,
    retry_step: String,
    evidence: String,
    repairs: HashMap<String, String>,
    instructions: String,
    read: String,
    accepted: HashMap<String, String>,
    criteria: HashMap<String, String>,
    clarify_question: String,
}

// The shared literal is JSON with a TypeScript export wrapper. Neither
// building the wheel nor the Wasm binary needs Node or a compiled Core.
pub static PROMPTS: LazyLock<Prompts> = LazyLock::new(|| {
    let text = include_str!("../../../packages/core/src/loop/prompts.ts")
        .trim()
        .strip_prefix("export default ")
        .and_then(|s| s.strip_suffix(';'))
        .expect("expected an exported JSON literal");
    serde_json::from_str(text).expect("invalid prompt catalog")
});

// Preserve Jev's criterion order across hosts.
#[derive(Serialize)]
struct Rubric<'a> {
    r#type: &'static str,
    instructions: String,
    criteria: Criteria<'a>,
}

#[derive(Serialize)]
struct Criteria<'a> {
    accept: &'a str,
    retry: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    arguments: Option<&'a str>,
    lookup: &'a str,
    clarify: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked: Option<&'a str>,
}

impl Prompts {
    // Terminal transports send separate system messages. Free-text hosts
    // receive a single instruction string in the SDK's original order.
    pub fn system(
        &self,
        terminal: Option<&str>,
        has_tools: bool,
        replies: bool,
        correction: Option<&str>,
        rejected_step: bool,
        has_reads: bool,
    ) -> Value {
        let repair = correction.map(|key| self.repairs[key].as_str());
        let feedback = has_reads.then_some(self.completed_read.as_str());
        let evidence = has_tools.then_some(self.evidence.as_str());
        if let Some(app) = terminal {
            let guidance = [
                (!app.is_empty()).then_some(app),
                evidence,
                rejected_step.then_some(self.retry_step.as_str()),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
            let messages = [
                replies.then_some(self.language.as_str()),
                repair,
                feedback,
                (!guidance.is_empty()).then_some(guidance.as_str()),
            ];
            return json!(messages.into_iter().flatten().collect::<Vec<_>>());
        }
        let parts = [Some(self.language.as_str()), evidence, repair, feedback];
        json!(parts.into_iter().flatten().collect::<Vec<_>>().join(" "))
    }

    pub fn rubric(&self, kind: &str, read: bool) -> String {
        let c = &self.criteria;
        let question = Rubric {
            r#type: "choice",
            instructions: if read {
                self.read.clone()
            } else {
                self.instructions.replace("{kind}", kind)
            },
            criteria: Criteria {
                accept: &self.accepted[kind],
                retry: &c["retry"],
                arguments: (kind == "operation").then_some(&c["arguments"]),
                lookup: &c["lookup"],
                clarify: if kind == "question" {
                    &self.clarify_question
                } else {
                    &c["clarify"]
                },
                blocked: (kind != "limitation").then_some(&c["blocked"]),
            },
        };
        serde_json::to_string(&question).unwrap()
    }
}
