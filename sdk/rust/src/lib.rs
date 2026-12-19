//! Experimental synchronous binding for the shared turn runtime.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// A turn has one owner. Drop ends its lifetime even if a callback fails.
pub struct Turn(turn_probe::Turn);

impl Turn {
    pub fn open(steps: u32, catalog_json: &str) -> Result<Self, &'static str> {
        turn_probe::start(steps, catalog_json).map(Self)
    }

    pub fn step(&mut self, receipt_json: &str) -> Result<String, &'static str> {
        self.0.step_json(receipt_json)
    }

    /// Explicit close consumes the handle.
    ///
    /// ```compile_fail
    /// let mut turn = agent_inside::Turn::open(1, "[]").unwrap();
    /// turn.close();
    /// turn.step(r#"{"value":null}"#).unwrap();
    /// ```
    pub fn close(self) {}
}

pub type Reply = Result<Value, &'static str>;

/// One required string argument and a host-projected JSON result.
pub struct Tool<'a> {
    name: &'a str,
    argument: &'a str,
    read: Box<dyn Fn(&str) -> Reply + 'a>,
    enabled: Box<dyn Fn() -> bool + 'a>,
}

impl<'a> Tool<'a> {
    pub fn read(name: &'a str, argument: &'a str, read: impl Fn(&str) -> Reply + 'a) -> Self {
        Self {
            name,
            argument,
            read: Box::new(read),
            enabled: Box::new(|| true),
        }
    }

    pub fn enabled(mut self, check: impl Fn() -> bool + 'a) -> Self {
        self.enabled = Box::new(check);
        self
    }

    fn definition(&self) -> Value {
        json!({"name": self.name, "kind":"read", "parameters": {
            "type":"object", "properties":{(self.argument):{"type":"string"}},
            "required":[self.argument], "additionalProperties":false
        }})
    }
}

// Deserialize only host requests supported by the read-only agent.
// The raw Turn API remains available for the complete protocol.
#[derive(Deserialize)]
#[serde(untagged)]
enum Request {
    Complete { complete: String },
    Execute { execute: Vec<Value> },
    Generate { generate: Generation },
    Review { review: Value, rubric: String },
    Stop { stop: String },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Generation {
    #[serde(skip_serializing)]
    view: View,
    system: String,
    tools: Vec<String>,
    max_parallel_reads: u64,
    replies: Value,
    required: Value,
    rejected_arguments: Value,
}

#[derive(Deserialize)]
struct View {
    generation: Value,
    review: Value,
}

pub struct Agent<'a, M> {
    model: M,
    tools: Vec<Tool<'a>>,
}

impl<'a, M: FnMut(&str, &Value) -> Reply> Agent<'a, M> {
    pub fn new(model: M, tools: impl IntoIterator<Item = Tool<'a>>) -> Self {
        Self {
            model,
            tools: tools.into_iter().collect(),
        }
    }

    /// Run one read-only turn. Only the shared runtime can request execution.
    pub fn run(&mut self, question: &str) -> Result<String, &'static str> {
        let active: Vec<_> = self.tools.iter().filter(|t| (t.enabled)()).collect();
        let catalog: Vec<_> = active.iter().map(|t| t.definition()).collect();
        let mut turn = turn_probe::start_default(json!(catalog))?;
        let mut response = Value::Null;
        let mut results = Vec::new();
        let mut review_plan = Value::Null;
        let mut offered = Vec::new();
        loop {
            let request = serde_json::from_value(turn.step_value(response)?)
                .map_err(|_| "invalid request")?;
            if active.iter().any(|t| !(t.enabled)()) {
                return Err("access changed");
            }
            response = match request {
                Request::Complete { complete } => return Ok(complete),
                Request::Stop { stop } => {
                    return Err(if stop == "max_steps" {
                        "max_steps"
                    } else {
                        "turn stopped"
                    });
                }
                Request::Execute { execute } => read_batch(&active, execute, &mut results)?,
                Request::Generate { generate } => {
                    offered = catalog
                        .iter()
                        .filter(|t| generate.tools.iter().any(|name| t["name"] == *name))
                        .collect();
                    let prompt = json!({
                        "generate": generate,
                        "evidence": evidence(&results, &generate.view.generation),
                        "tools": offered
                    });
                    review_plan = generate.view.review;
                    (self.model)(question, &prompt)?
                }
                Request::Review { review, rubric } => {
                    let prompt = json!({"review":review,"rubric":rubric,"tools":offered,
                        "evidence":evidence(&results,&review_plan)});
                    (self.model)(question, &prompt)?
                }
            }
        }
    }
}

fn read_batch(active: &[&Tool<'_>], calls: Vec<Value>, results: &mut Vec<(Value, Value)>) -> Reply {
    let mut batch = Vec::new();
    for call in calls {
        let tool = active
            .iter()
            .find(|t| t.name == call["name"])
            .ok_or("unavailable")?;
        let argument = call["args"][tool.argument]
            .as_str()
            .ok_or("invalid argument")?;
        if !(tool.enabled)() {
            return Err("access changed");
        }
        let result = (tool.read)(argument)?;
        results.push((call, result.clone()));
        batch.push(result);
    }
    Ok(Value::Array(batch))
}

fn evidence(results: &[(Value, Value)], projection: &Value) -> Value {
    Value::Array(
        results
            .iter()
            .enumerate()
            .filter_map(|(i, (call, original))| {
                let replacement = projection.get(i.to_string())?;
                let result = if replacement.is_null() {
                    original
                } else {
                    replacement
                };
                Some(json!({"call":call,"result":result}))
            })
            .collect(),
    )
}
