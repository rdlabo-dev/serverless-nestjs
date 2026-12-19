// Synchronous scratch space. Page operations erase the cursor or serialized result window before returning.
use crate::billing::*;
use serde_json::Value;
use std::cell::RefCell;

thread_local! {static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };}

#[unsafe(no_mangle)]
pub extern "C" fn buffer(size: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|bytes| {
        bytes.resize(size, 0);
        bytes.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn chat_previews() -> usize {
    transform(crate::chat_previews::pairs)
}

#[unsafe(no_mangle)]
pub extern "C" fn read_summaries() -> usize {
    transform(crate::read_summaries::summarize)
}

fn transform(map: fn(&str) -> Option<String>) -> usize {
    BUFFER.with_borrow_mut(|bytes| {
        let value = std::str::from_utf8(bytes).ok().and_then(map);
        *bytes = value.unwrap_or_default().into_bytes();
        bytes.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn valid_preview(with_revision: bool) -> bool {
    BUFFER.with_borrow_mut(|bytes| {
        let valid = bytes.len() <= crate::interrupt::MAX_BYTES
            && serde_json::from_slice(bytes).is_ok_and(|value| {
                crate::interrupt::valid_preview(&value, with_revision, bytes.len())
            });
        bytes.fill(0);
        bytes.clear();
        valid
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn resume(approved: bool, same_target: bool, expired: bool) -> usize {
    BUFFER.with_borrow_mut(|bytes| {
        let state = std::str::from_utf8(bytes).unwrap_or_default();
        // The TypeScript thread stores completed states only as receipts.
        let decision = crate::interrupt::resume(state, approved, same_target, expired, true);
        bytes.clear();
        bytes.extend_from_slice(decision.as_bytes());
        bytes.len()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn measure() -> usize {
    BUFFER.with_borrow_mut(|bytes| {
        let result = serde_json::from_slice(bytes).ok().and_then(calculate);
        *bytes = result.unwrap_or_default().into_bytes();
        bytes.len()
    })
}

fn calculate(facts: Value) -> Option<String> {
    if let Some(terms) = facts["terms"].as_array() {
        let sum = terms
            .iter()
            .try_fold(bigdecimal::BigDecimal::from(0), |sum, term| {
                let value = match term[0].as_str() {
                    Some(s) if s.starts_with('.') => return None,
                    Some(s) => balance(s, 1024).ok()?,
                    None => decimal(&term[0])?,
                };
                Some(sum + value * count(&term[1])?)
            })?;
        if let Some(limit) = facts.get("limit") {
            return Some(within(&sum, &decimal(limit)?, facts["unknown"].as_bool()?).to_string());
        }
        return Some(sum.normalized().to_plain_string());
    }
    let cost = price(
        &facts,
        &facts["rate"],
        count(&facts["inputTokens"]),
        count(&facts["outputTokens"]),
    )?;
    Some(cost.normalized().to_plain_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn failure_index(status: f64) -> i32 {
    BUFFER.with_borrow(|bytes| {
        crate::signals::failure_index(
            crate::limits::count(status),
            std::str::from_utf8(bytes).ok(),
        )
        .map_or(-1, |i| i as i32)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn retry_after() -> f64 {
    BUFFER.with_borrow(|bytes| {
        std::str::from_utf8(bytes)
            .ok()
            .and_then(crate::signals::retry_ms)
            .map_or(f64::NAN, |ms| ms as f64)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn page_slice(utf16_len: usize) -> usize {
    BUFFER.with_borrow_mut(|bytes| {
        let units = std::str::from_utf8(bytes)
            .map(|slice| crate::window::slice_bytes(slice, utf16_len).1)
            .unwrap_or(0);
        bytes.fill(0);
        bytes.clear();
        units
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn page_cursor(utf16_len: usize) -> f64 {
    BUFFER.with_borrow_mut(|bytes| {
        let offset = std::str::from_utf8(bytes)
            .ok()
            .and_then(|input| input.split_once('\n'))
            .and_then(|(version, cursor)| crate::window::parse_cursor(cursor, version, utf16_len))
            .map_or(f64::NAN, |value| value as f64);
        bytes.fill(0);
        bytes.clear();
        offset
    })
}
