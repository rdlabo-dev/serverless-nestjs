// Field IDs intern (name, scalar type) within a single authorized offer.
// A read with more than one possible input is never a fixed starting point.
#[derive(Default)]
pub struct Reads {
    inputs: Vec<Option<usize>>,
    fields: Vec<Field>,
    completed: Vec<bool>,
}

#[derive(Default)]
struct Field {
    source: Option<(usize, bool)>,
    ambiguous: bool,
    consumed: bool,
}

impl Reads {
    pub fn new(count: usize) -> Self {
        Self {
            inputs: vec![None; count],
            completed: vec![false; count],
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
        self.field(field).consumed = true;
    }

    pub fn output(&mut self, slot: usize, field: usize, seen: bool) {
        if self.inputs[slot] == Some(field) {
            return; // An echoed argument does not establish another source.
        }
        let edge = self.field(field);
        edge.ambiguous |= edge.source.is_some();
        edge.source = Some((slot, seen));
    }

    pub fn source(&self, slot: usize) -> Option<(usize, bool)> {
        let field = self.fields.get(self.inputs[slot]?)?;
        if field.ambiguous { None } else { field.source }
    }

    // Hints only. A question may carry an ID even when the host supplied none.
    pub fn rank(&self, slot: usize) -> u32 {
        match self.source(slot) {
            Some((_, true)) => 0,
            None => 1,
            Some((_, false)) => 2,
        }
    }

    pub fn finish(&mut self) {
        self.completed.fill(false);
        for field in &self.fields {
            if field.consumed
                && !field.ambiguous
                && let Some((source, true)) = field.source
            {
                self.completed[source] = true;
            }
        }
    }

    pub fn omit(&self, slot: usize) -> bool {
        // A downstream read waits only while an upstream read is ready.
        // Bound the walk so cycles without evidence keep their original offer.
        let mut current = slot;
        for _ in 0..self.inputs.len() {
            match self.source(current) {
                Some((_, true)) => return current != slot || self.completed[slot],
                Some((parent, false)) => current = parent,
                None => break,
            }
        }
        self.completed[slot]
    }
}

#[test]
fn only_unambiguous_completed_links_change_the_offer() {
    let mut reads = Reads::new(5);
    reads.input(1, 10);
    reads.input(2, 20);
    reads.output(0, 10, true);
    reads.output(1, 10, true);
    reads.output(1, 20, false);
    reads.finish();
    assert_eq!(
        (0..5).filter(|&i| !reads.omit(i)).collect::<Vec<_>>(),
        [1, 3, 4]
    );
    reads.output(3, 10, true);
    reads.finish();
    assert!((0..5).all(|i| !reads.omit(i)));
}
