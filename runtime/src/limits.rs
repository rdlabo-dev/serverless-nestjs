// Quantities are safe JS integers at both ingress points. NaN represents
// missing data on the numeric Wasm boundary, never a zero charge.
pub const DEFAULT_PARALLEL_READS: u64 = 1;
pub const MAX: u64 = (1 << 53) - 1;

pub fn count(n: f64) -> Option<u64> {
    ((0.0..=MAX as f64).contains(&n) && n.fract() == 0.0).then_some(n as u64)
}

pub fn sum(total: Option<u64>, next: Option<u64>) -> Option<u64> {
    total?.checked_add(next?).filter(|n| *n <= MAX)
}

// The lower bound remains billable even when one observation is missing.
pub fn complete(known: u64, missing: bool) -> Option<u64> {
    (!missing).then_some(known)
}

pub fn grant(limit: u64, used: u64, requested: u64, partial: bool, unknown: bool) -> u64 {
    let remaining = limit.saturating_sub(used);
    if unknown || (!partial && requested > remaining) {
        0
    } else {
        requested.min(remaining)
    }
}

pub fn exhausted(known: Option<u64>, limit: Option<u64>, reserved: bool) -> bool {
    match known {
        None => reserved || limit.is_some(),
        Some(n) => limit.is_some_and(|cap| n >= cap),
    }
}
