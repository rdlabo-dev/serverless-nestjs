use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::LazyLock};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompts {
    pub language: String,
    pub evidence: String,
    pub repairs: HashMap<String, String>,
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
