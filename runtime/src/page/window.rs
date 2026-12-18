// Shared UTF-16 offset pagination policy. The host owns JSON serialization and
// SHA-256 versioning; Rust owns cursor validation, budget arithmetic and page boundaries.

const RESULT_BYTES: usize = 8192;
const ENVELOPE_RESERVE: usize = 128;
const CURSOR_LIMIT: usize = 96;

fn json_char_bytes(ch: char) -> usize {
    match ch {
        '"' | '\\' | '\x08' | '\x0c' | '\n' | '\r' | '\t' => 2,
        c if (c as u32) < 0x20 => 6,
        c => c.len_utf8(),
    }
}

// Reserve room for the widest possible cursor: `{"text":"","nextOffset":<null|len>}`.
fn overhead(utf16_len: usize) -> usize {
    let cursor_len = if utf16_len < 1000 {
        4
    } else {
        utf16_len.ilog10() as usize + 1
    };
    25 + cursor_len
}

pub fn parse_cursor(cursor: &str, version: &str, utf16_len: usize) -> Option<usize> {
    if cursor.is_empty() || cursor.len() > CURSOR_LIMIT {
        return None;
    }
    let (previous, raw) = cursor.split_once(':')?;
    if previous != version
        || raw.is_empty()
        || raw.starts_with('0')
        || !raw.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let offset: usize = raw.parse().ok()?;
    (offset > 0 && offset < utf16_len).then_some(offset)
}

// Return both host byte and UTF-16 offsets for the same page boundary.
pub fn slice_bytes(slice: &str, utf16_len: usize) -> (usize, usize) {
    let mut remaining = RESULT_BYTES - ENVELOPE_RESERVE - overhead(utf16_len);
    let mut bytes = 0;
    let mut units = 0;
    for ch in slice.chars() {
        let width = json_char_bytes(ch);
        if width > remaining {
            break;
        }
        remaining -= width;
        bytes += ch.len_utf8();
        units += ch.len_utf16();
    }
    (bytes, units)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_char_bytes_matches_json_escaping_and_utf8() {
        assert_eq!(json_char_bytes('a'), 1);
        assert_eq!(json_char_bytes('"'), 2);
        assert_eq!(json_char_bytes('\\'), 2);
        assert_eq!(json_char_bytes('\n'), 2);
        assert_eq!(json_char_bytes('\0'), 6);
        assert_eq!(json_char_bytes('\x1f'), 6);
        assert_eq!(json_char_bytes('é'), 2);
        assert_eq!(json_char_bytes('€'), 3);
        assert_eq!(json_char_bytes('🍷'), 4);
    }

    #[test]
    fn overhead_accounts_for_null_and_four_digit_offsets() {
        assert_eq!(overhead(0), r#"{"text":"","nextOffset":null}"#.len());
        assert_eq!(overhead(999), r#"{"text":"","nextOffset":null}"#.len());
        assert_eq!(overhead(1000), r#"{"text":"","nextOffset":1000}"#.len());
        assert_eq!(overhead(12345), r#"{"text":"","nextOffset":12345}"#.len());
    }
}
