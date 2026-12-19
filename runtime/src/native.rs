// Private C ABI for the Swift and JNI probes. See runtime/include/turn.h for ownership.
use super::{Turn, start};
use std::ffi::{CString, c_char};
use std::{ptr, slice, str};

#[unsafe(no_mangle)]
pub extern "C" fn turn_default_steps() -> u32 {
    super::policy::DEFAULT_STEPS
}

pub struct TurnHandle {
    turn: Turn,
    output: CString,
}

// The host supplies a readable UTF-8 span for the duration of this call.
// Treat invalid UTF-8 as malformed JSON so step_json closes the turn.
unsafe fn input<'a>(data: *const c_char, length: usize) -> &'a str {
    if data.is_null() || length > isize::MAX as usize {
        return "";
    }
    str::from_utf8(unsafe { slice::from_raw_parts(data.cast(), length) }).unwrap_or("")
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn turn_open(
    steps: u32,
    data: *const c_char,
    length: usize,
) -> *mut TurnHandle {
    let Ok(turn) = start(steps, unsafe { input(data, length) }) else {
        return ptr::null_mut();
    };
    Box::into_raw(Box::new(TurnHandle {
        turn,
        output: CString::default(),
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn turn_step(
    handle: *mut TurnHandle,
    data: *const c_char,
    length: usize,
) -> *const c_char {
    // Only the owner calls step, and the handle remains live until close.
    let Some(handle) = (unsafe { handle.as_mut() }) else {
        return ptr::null();
    };
    let Ok(reply) = handle.turn.step_json(unsafe { input(data, length) }) else {
        return ptr::null();
    };
    let Ok(text) = CString::new(reply) else {
        return ptr::null();
    };
    handle.output = text;
    handle.output.as_ptr()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn turn_close(handle: *mut TurnHandle) {
    if !handle.is_null() {
        // The owner hands back exactly the allocation from turn_open.
        drop(unsafe { Box::from_raw(handle) });
    }
}

#[test]
fn malformed_utf8_closes_only_the_receiving_handle() {
    let catalog = b"[]";
    let valid = br#"{"value":null}"#;
    // SAFETY: both allocations remain live and are closed exactly once.
    unsafe {
        let first = turn_open(1, catalog.as_ptr().cast(), catalog.len());
        let second = turn_open(1, catalog.as_ptr().cast(), catalog.len());
        assert!(!first.is_null() && !second.is_null());
        assert!(turn_step(first, [0xff_u8].as_ptr().cast(), 1).is_null());
        assert!(turn_step(first, valid.as_ptr().cast(), valid.len()).is_null());
        assert!(!turn_step(second, valid.as_ptr().cast(), valid.len()).is_null());
        turn_close(first);
        turn_close(second);
    }
}

#[test]
fn native_defaults_follow_shared_policy() {
    assert_eq!(turn_default_steps(), super::policy::DEFAULT_STEPS);
}
