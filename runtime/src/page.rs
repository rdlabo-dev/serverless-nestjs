mod window;

pub struct Page<'a> {
    pub text: &'a str,
    pub next_cursor: Option<String>,
    pub restarted: bool,
}

pub fn page_result<'a>(source: &'a str, version: &str, cursor: Option<&str>) -> Page<'a> {
    let utf16_len = source.encode_utf16().count();
    let parsed = cursor.and_then(|value| window::parse_cursor(value, version, utf16_len));
    let mut byte_start = 0usize;
    let mut utf16_start = 0usize;
    if let Some(target) = parsed {
        let mut pos = 0usize;
        for (byte_index, ch) in source.char_indices() {
            if pos == target {
                byte_start = byte_index;
                utf16_start = target;
                break;
            }
            if pos > target {
                break;
            }
            pos += ch.len_utf16();
        }
    }
    let (byte_count, utf16_count) = window::slice_bytes(&source[byte_start..], utf16_len);
    let end = utf16_start + utf16_count;
    Page {
        text: &source[byte_start..byte_start + byte_count],
        next_cursor: (end < utf16_len).then(|| format!("{version}:{end}")),
        restarted: cursor.is_some_and(|value| !value.is_empty()) && utf16_start == 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
