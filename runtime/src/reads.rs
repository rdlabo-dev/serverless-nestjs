// Field IDs intern (name, scalar type) within a single authorized offer.
#[derive(Default)]
pub struct Reads {
    inputs: Vec<Option<usize>>,
    fields: Vec<Field>,
}

#[derive(Default)]
struct Field {
    source: Option<usize>,
    ambiguous: bool,
}

impl Reads {
    pub fn new(count: usize) -> Self {
        Self {
            inputs: vec![None; count],
            fields: vec![],
        }
    }

    fn field(&mut self, index: usize) -> &mut Field {
        if index >= self.fields.len() {
            self.fields.resize_with(index + 1, Field::default);
        }
        &mut self.fields[index]
    }

    pub fn input(&mut self, slot: usize, field: usize) {
        self.inputs[slot] = Some(field);
    }

    pub fn output(&mut self, slot: usize, field: usize) {
        if self.inputs[slot] == Some(field) {
            return; // An echoed argument does not establish another source.
        }
        let edge = self.field(field);
        edge.ambiguous |= edge.source.is_some();
        edge.source = Some(slot);
    }

    pub fn source(&self, slot: usize) -> Option<usize> {
        let field = self.fields.get(self.inputs[slot]?)?;
        if field.ambiguous { None } else { field.source }
    }
}

#[test]
fn an_echo_does_not_compete_with_a_source_but_another_producer_does() {
    let mut reads = Reads::new(3);
    reads.input(1, 10);
    reads.output(0, 10);
    reads.output(1, 10);
    assert_eq!(reads.source(1), Some(0));
    reads.output(2, 10);
    assert_eq!(reads.source(1), None);
}
