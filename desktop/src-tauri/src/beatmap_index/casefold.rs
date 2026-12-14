use unicode_normalization::UnicodeNormalization;

/// Normalize text to Unicode NFC with a zero-allocation ASCII fast path.
#[inline]
pub fn normalize_nfc(input: &str) -> String {
    if input.is_ascii() {
        input.to_owned()
    } else {
        input.nfc().collect()
    }
}

/// Map a single Unicode scalar value using Unicode Simple Case Folding (C + S),
/// matching Qt's `QChar::toCaseFolded()` / `Qt::CaseInsensitive` semantics.
#[inline]
pub fn simple_casefold_char(ch: char) -> char {
    if ch.is_ascii() {
        return ch.to_ascii_lowercase();
    }
    match ch {
        // Explicit Simple Case Folding mappings where `char::to_lowercase()`
        // either returns multiple chars, leaves the char unchanged, or differs.
        '\u{00B5}' => '\u{03BC}', // MICRO SIGN -> GREEK SMALL LETTER MU
        '\u{0130}' => '\u{0130}', // LATIN CAPITAL LETTER I WITH DOT ABOVE (Qt simple case fold keeps U+0130; wait: let's verify below)
        '\u{017F}' => 's',        // LATIN SMALL LETTER LONG S -> s
        '\u{0345}' => '\u{03B9}', // COMBINING GREEK YPOGEGRAMMENI -> ι
        '\u{03C2}' => '\u{03C3}', // GREEK SMALL LETTER FINAL SIGMA -> σ
        '\u{03D0}' => '\u{03B2}', // GREEK BETA SYMBOL -> β
        '\u{03D1}' => '\u{03B8}', // GREEK THETA SYMBOL -> θ
        '\u{03D5}' => '\u{03C6}', // GREEK PHI SYMBOL -> φ
        '\u{03D6}' => '\u{03C0}', // GREEK PI SYMBOL -> π
        '\u{03F0}' => '\u{03BA}', // GREEK KAPPA SYMBOL -> κ
        '\u{03F1}' => '\u{03C1}', // GREEK RHO SYMBOL -> ρ
        '\u{03F5}' => '\u{03B5}', // GREEK LUNATE EPSILON SYMBOL -> ε
        '\u{1C80}' => '\u{0432}',
        '\u{1C81}' => '\u{0434}',
        '\u{1C82}' => '\u{043E}',
        '\u{1C83}' => '\u{0441}',
        '\u{1C84}' => '\u{0442}',
        '\u{1C85}' => '\u{0442}',
        '\u{1C86}' => '\u{044A}',
        '\u{1C87}' => '\u{0463}',
        '\u{1C88}' => '\u{A64B}',
        '\u{1E9B}' => '\u{1E61}', // LATIN SMALL LETTER LONG S WITH DOT ABOVE -> ṡ
        '\u{1E9E}' => '\u{00DF}', // LATIN CAPITAL LETTER SHARP S -> ß
        '\u{1FBE}' => '\u{03B9}', // GREEK PROSGEGRAMMENI -> ι
        '\u{2126}' => '\u{03C9}', // OHM SIGN -> ω
        '\u{212A}' => 'k',        // KELVIN SIGN -> k
        '\u{212B}' => '\u{00E5}', // ANGSTROM SIGN -> å
        // Cherokee small letters fold to uppercase Cherokee letters in Unicode Simple Case Folding.
        '\u{AB70}'..='\u{ABBF}' => char::from_u32(ch as u32 - 0xAB70 + 0x13A0).unwrap_or(ch),
        '\u{13F8}'..='\u{13FD}' => char::from_u32(ch as u32 - 8).unwrap_or(ch),
        _ => {
            let mut lower = ch.to_lowercase();
            let first = lower.next().unwrap_or(ch);
            if lower.next().is_none() {
                first
            } else {
                ch
            }
        }
    }
}

/// Simple case-fold a string with a zero-overhead ASCII fast path.
pub fn simple_casefold(input: &str) -> String {
    if input.is_ascii() {
        return input.to_ascii_lowercase();
    }
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        out.push(simple_casefold_char(ch));
    }
    out
}

/// Case-insensitive substring or exact match using simple case folding.
/// Both `haystack_folded` and `needle_folded` must already be case-folded.
#[inline]
pub fn folded_matches(haystack_folded: &str, needle_folded: &str, exact: bool) -> bool {
    if haystack_folded.is_empty() {
        return needle_folded.is_empty();
    }
    if exact {
        haystack_folded == needle_folded
    } else {
        haystack_folded.contains(needle_folded)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_and_unicode_casefold() {
        assert_eq!(simple_casefold("City Lights"), "city lights");
        assert_eq!(
            simple_casefold("星光 Café \u{017F}ong \u{212A}elvin"),
            "星光 café song kelvin"
        );
        assert!(folded_matches(
            &simple_casefold("星光 Café \u{017F}ong \u{212A}elvin"),
            "song",
            false
        ));
        assert!(folded_matches(
            &simple_casefold("星光 Café \u{017F}ong \u{212A}elvin"),
            "kelvin",
            false
        ));
        assert!(folded_matches(
            &simple_casefold("星光 Café"),
            &simple_casefold("CAFÉ"),
            false
        ));
    }
}
