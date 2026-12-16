use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Dialogue {
    question: String,
    prior: Vec<[String; 2]>,
}

impl Dialogue {
    pub fn extend(&mut self, text: &str) {
        self.question.push('\n');
        self.question.push_str(text);
    }

    // Core's default packed text budget. Reserve the current question,
    // then prepend whole user/assistant pairs from newest to oldest.
    pub fn recent(&self) -> &[[String; 2]] {
        let mut bytes =
            r#"{"messages":[]}"#.len() + serde_json::to_string(&self.question).unwrap().len();
        let mut first = self.prior.len();
        for pair in self.prior.iter().rev() {
            for text in pair {
                bytes += 1 + serde_json::to_string(text).unwrap().len();
            }
            if bytes > 16384 {
                break;
            }
            first -= 1;
        }
        &self.prior[first..]
    }
}
