// Shared UTF-16 offset pagination policy. The host owns JSON serialization and
// SHA-256 versioning; Rust owns cursor validation, budget arithmetic and page boundaries.

pub const RESULT_BYTES: usize = 8192;
pub const ENVELOPE_RESERVE: usize = 128;
pub const CURSOR_LIMIT: usize = 96;
pub const MIN_LIMIT: usize = 128;

pub fn json_char_bytes(ch: char) -> usize {
    match ch {
        '"' | '\\' | '\x08' | '\x0c' | '\n' | '\r' | '\t' => 2,
        c if (c as u32) < 0x20 => 6,
        c => c.len_utf8(),
    }
}

// Reserve room for the widest possible cursor: `{"text":"","nextOffset":<null|len>}`.
pub fn overhead(utf16_len: usize) -> usize {
    let cursor_len = if utf16_len < 1000 {
        4
    } else {
        utf16_len.ilog10() as usize + 1
    };
    25 + cursor_len
}

pub fn budget(max_bytes: usize, utf16_len: usize) -> Option<usize> {
    (max_bytes >= MIN_LIMIT).then(|| max_bytes.saturating_sub(overhead(utf16_len)))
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

#[allow(dead_code)]
pub fn slice_utf16_len(slice: &str, mut remaining: usize) -> usize {
    let mut units = 0;
    for ch in slice.chars() {
        let width = json_char_bytes(ch);
        if width > remaining {
            break;
        }
        remaining -= width;
        units += ch.len_utf16();
    }
    units
}

#[allow(dead_code)]
pub fn slice_bytes(slice: &str, mut remaining: usize) -> (usize, usize) {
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

#[allow(dead_code)]
pub struct Page<'a> {
    pub text: &'a str,
    pub next_cursor: Option<String>,
    pub restarted: bool,
}

#[allow(dead_code)]
pub fn page_result<'a>(source: &'a str, version: &str, cursor: Option<&str>) -> Page<'a> {
    let mut utf16_len = 0usize;
    for ch in source.chars() {
        utf16_len += ch.len_utf16();
    }
    let parsed = cursor.and_then(|value| parse_cursor(value, version, utf16_len));
    let mut byte_start = 0usize;
    let mut utf16_start = 0usize;
    let mut resumed = false;
    if let Some(target) = parsed {
        let mut pos = 0usize;
        for (byte_index, ch) in source.char_indices() {
            if pos == target {
                byte_start = byte_index;
                utf16_start = target;
                resumed = true;
                break;
            }
            if pos > target {
                break;
            }
            pos += ch.len_utf16();
        }
    }
    let remaining = budget(RESULT_BYTES - ENVELOPE_RESERVE, utf16_len).unwrap_or(0);
    let (byte_count, utf16_count) = slice_bytes(&source[byte_start..], remaining);
    let end = utf16_start + utf16_count;
    Page {
        text: &source[byte_start..byte_start + byte_count],
        next_cursor: (end < utf16_len).then(|| format!("{version}:{end}")),
        restarted: cursor.is_some_and(|value| !value.is_empty()) && !resumed,
    }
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
        assert_eq!(budget(127, 10), None);
        assert_eq!(budget(128, 10), Some(128 - 29));
    }

    #[test]
    fn page_result_rejects_surrogate_midpoints_and_extra_colons() {
        let source = format!(r#"{{"items":["{}"]}}"#, "🍷".repeat(3000));
        let version = "a".repeat(64);
        let first = page_result(&source, &version, None);
        assert!(!first.restarted);
        let cursor = first.next_cursor.as_deref().unwrap();
        let second = page_result(&source, &version, Some(cursor));
        assert!(!second.restarted);
        assert_eq!(second.next_cursor, None);
        assert_eq!(format!("{}{}", first.text, second.text), source);

        // Surrogate midpoint inside the first emoji must restart from 0.
        let emoji_start: usize = source[..source.find('🍷').unwrap()]
            .chars()
            .map(char::len_utf16)
            .sum();
        let mid_cursor = format!("{version}:{}", emoji_start + 1);
        let restarted = page_result(&source, &version, Some(&mid_cursor));
        assert!(restarted.restarted);
        assert_eq!(restarted.text, first.text);

        let extra_cursor = format!("{cursor}:extra");
        let restarted_extra = page_result(&source, &version, Some(&extra_cursor));
        assert!(restarted_extra.restarted);
        assert_eq!(restarted_extra.text, first.text);
    }
}
