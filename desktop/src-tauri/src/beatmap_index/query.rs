use rusqlite::types::Value as SqlValue;
use rusqlite::Connection;

use super::casefold::{folded_matches, normalize_nfc, simple_casefold};
use super::parser::{parse_number, parse_online_id, DifficultyRow};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Field {
    Keyword,
    Artist,
    Title,
    Creator,
    Difficulty,
    Source,
    Tags,
    Ar,
    Cs,
    Od,
    Hp,
    Bpm,
    Length,
    Drain,
    Keys,
    Mode,
    Id,
    SetId,
    Stars,
    Status,
    Played,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Operator {
    Equal,
    NotEqual,
    Less,
    LessEqual,
    Greater,
    GreaterEqual,
}

#[derive(Clone, Debug)]
struct Condition {
    field: Field,
    op: Operator,
    folded_value: String,
    number: f64,
    mode_mask: u8,
    status_mask: u8,
    exact: bool,
}

#[derive(Clone, Debug)]
pub struct ParsedQuery {
    conditions: Vec<Condition>,
    error: String,
    search_id: i64,
}

pub struct QueryOutput {
    pub paths: Vec<String>,
    pub error: String,
    pub used_fts: bool,
}

fn parse_duration_value(text: &str) -> Option<f64> {
    if let Some(secs) = parse_number(text) {
        if secs >= 0.0 {
            return Some(secs);
        }
    }
    if let Some(clock) = parse_clock_duration(text) {
        return Some(clock);
    }
    parse_unit_duration(text)
}

/// Match `^(?:(\d+):)?(\d+):([0-5]?\d(?:\.\d+)?)$`
fn parse_clock_duration(text: &str) -> Option<f64> {
    let parts: Vec<&str> = text.split(':').collect();
    if parts.len() != 2 && parts.len() != 3 {
        return None;
    }
    let is_digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (hours_str, mins_str, secs_str) = if parts.len() == 3 {
        if !is_digits(parts[0]) || !is_digits(parts[1]) {
            return None;
        }
        (Some(parts[0]), parts[1], parts[2])
    } else {
        if !is_digits(parts[0]) {
            return None;
        }
        (None, parts[0], parts[1])
    };
    // Validate seconds: [0-5]?\d(?:\.\d+)?
    let (int_part, frac_part) = match secs_str.split_once('.') {
        Some((i, f)) => {
            if !is_digits(f) {
                return None;
            }
            (i, Some(f))
        }
        None => (secs_str, None),
    };
    let ib = int_part.as_bytes();
    let valid_sec_int = match ib.len() {
        1 => ib[0].is_ascii_digit(),
        2 => (b'0'..=b'5').contains(&ib[0]) && ib[1].is_ascii_digit(),
        _ => false,
    };
    if !valid_sec_int {
        return None;
    }
    let _ = frac_part;
    let hours = match hours_str {
        Some(h) => h.parse::<f64>().ok()?,
        None => 0.0,
    };
    let minutes = mins_str.parse::<f64>().ok()?;
    let seconds = parse_number(secs_str)?;
    if !hours.is_finite() || !minutes.is_finite() {
        return None;
    }
    let total = hours * 3600.0 + minutes * 60.0 + seconds;
    if total.is_finite() {
        Some(total)
    } else {
        None
    }
}

/// Match `^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$`
fn parse_unit_duration(text: &str) -> Option<f64> {
    if text.is_empty() {
        return None;
    }
    let bytes = text.as_bytes();
    let mut pos = 0usize;
    let mut total = 0.0_f64;

    let read_num = |start: usize| -> Option<(f64, usize)> {
        let mut p = start;
        while p < bytes.len() && bytes[p].is_ascii_digit() {
            p += 1;
        }
        if p == start {
            return None;
        }
        if p < bytes.len() && bytes[p] == b'.' {
            p += 1;
            let frac_start = p;
            while p < bytes.len() && bytes[p].is_ascii_digit() {
                p += 1;
            }
            if p == frac_start {
                return None;
            }
        }
        let val = text[start..p].parse::<f64>().ok()?;
        if !val.is_finite() {
            return None;
        }
        Some((val, p))
    };

    // Optional hours: <num>h
    if let Some((val, end)) = read_num(pos) {
        if end < bytes.len() && bytes[end] == b'h' {
            total += val * 3600.0;
            pos = end + 1;
        }
    }
    // Optional minutes: <num>m(?!s)
    if let Some((val, end)) = read_num(pos) {
        if end < bytes.len()
            && bytes[end] == b'm'
            && !(end + 1 < bytes.len() && bytes[end + 1] == b's')
        {
            total += val * 60.0;
            pos = end + 1;
        }
    }
    // Optional seconds: <num>s
    if let Some((val, end)) = read_num(pos) {
        if end < bytes.len() && bytes[end] == b's' {
            total += val;
            pos = end + 1;
        }
    }
    // Optional milliseconds: <num>ms
    if let Some((val, end)) = read_num(pos) {
        if end + 1 < bytes.len() && bytes[end] == b'm' && bytes[end + 1] == b's' {
            total += val / 1000.0;
            pos = end + 2;
        }
    }

    if pos == bytes.len() && total.is_finite() {
        Some(total)
    } else {
        None
    }
}

fn mode_token(word: &str) -> Option<u8> {
    match word {
        "osu" | "osu!" | "osu!standard" | "standard" | "o" | "0" => Some(0),
        "taiko" | "osu!taiko" | "t" | "1" => Some(1),
        "catch" | "osu!catch" | "ctb" | "c" | "2" => Some(2),
        "mania" | "osu!mania" | "m" | "3" => Some(3),
        _ => None,
    }
}

fn status_token(word: &str) -> Option<u8> {
    match word {
        "n" | "notsubmitted" => Some(1),
        "p" | "pending" => Some(2),
        "u" | "unknown" => Some(3),
        "r" | "ranked" => Some(4),
        "a" | "approved" => Some(5),
        "q" | "qualified" => Some(6),
        "l" | "loved" => Some(7),
        _ => None,
    }
}

fn field_from_key(key: &str) -> Option<Field> {
    match key {
        "artist" => Some(Field::Artist),
        "title" => Some(Field::Title),
        "creator" | "author" | "mapper" => Some(Field::Creator),
        "difficulty" | "diff" => Some(Field::Difficulty),
        "source" => Some(Field::Source),
        "tags" | "tag" => Some(Field::Tags),
        "ar" => Some(Field::Ar),
        "cs" => Some(Field::Cs),
        "od" => Some(Field::Od),
        "hp" | "dr" => Some(Field::Hp),
        "bpm" => Some(Field::Bpm),
        "length" => Some(Field::Length),
        "drain" => Some(Field::Drain),
        "key" | "keys" => Some(Field::Keys),
        "mode" => Some(Field::Mode),
        "id" => Some(Field::Id),
        "setid" => Some(Field::SetId),
        "star" | "stars" | "sr" => Some(Field::Stars),
        "status" => Some(Field::Status),
        "played" | "unplayed" => Some(Field::Played),
        _ => None,
    }
}

/// Match `\A([A-Za-z][A-Za-z0-9_]*)\s*((?:[!<>][=:])|==|[=:<>])\s*`
fn match_field_prefix(input: &str) -> Option<(String, Operator, &str)> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    let mut i = 1usize;
    while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
        i += 1;
    }
    let key = input[..i].to_ascii_lowercase();
    let after_key = &input[i..];
    let after_ws = after_key.trim_start();
    let (op, op_len) = if after_ws.starts_with("!=") || after_ws.starts_with("!:") {
        (Operator::NotEqual, 2)
    } else if after_ws.starts_with("<=") || after_ws.starts_with("<:") {
        (Operator::LessEqual, 2)
    } else if after_ws.starts_with(">=") || after_ws.starts_with(">:") {
        (Operator::GreaterEqual, 2)
    } else if after_ws.starts_with("==") {
        (Operator::Equal, 2)
    } else if after_ws.starts_with('=') || after_ws.starts_with(':') {
        (Operator::Equal, 1)
    } else if after_ws.starts_with('<') {
        (Operator::Less, 1)
    } else if after_ws.starts_with('>') {
        (Operator::Greater, 1)
    } else {
        return None;
    };
    let rest = after_ws[op_len..].trim_start();
    Some((key, op, rest))
}

impl ParsedQuery {
    pub fn parse(raw: &str) -> Self {
        let normalized = normalize_nfc(raw);
        let expression = normalized.trim();
        let search_id = parse_online_id(expression);
        let mut remaining = expression;
        let mut conditions = Vec::new();

        while !remaining.is_empty() {
            let mut key = String::new();
            let mut field = Field::Keyword;
            let mut op = Operator::Equal;

            if let Some((matched_key, matched_op, rest)) = match_field_prefix(remaining) {
                let Some(found) = field_from_key(&matched_key) else {
                    return Self {
                        conditions: Vec::new(),
                        error: format!("不支持筛选字段 {matched_key}"),
                        search_id,
                    };
                };
                key = matched_key;
                field = found;
                op = matched_op;
                remaining = rest;
            }

            let mut exact = false;
            let value: &str;
            if let Some(after_open) = remaining.strip_prefix('"') {
                let Some(close) = after_open.find('"') else {
                    return Self {
                        conditions: Vec::new(),
                        error: "搜索词缺少结束引号".to_owned(),
                        search_id,
                    };
                };
                value = &after_open[..close];
                remaining = &after_open[close + 1..];
                if let Some(after_bang) = remaining.strip_prefix('!') {
                    exact = true;
                    remaining = after_bang;
                }
                if let Some(next_ch) = remaining.chars().next() {
                    if !next_ch.is_whitespace() {
                        return Self {
                            conditions: Vec::new(),
                            error: "引号后的搜索条件须用空格隔开".to_owned(),
                            search_id,
                        };
                    }
                }
            } else {
                let end = remaining
                    .find(char::is_whitespace)
                    .unwrap_or(remaining.len());
                value = &remaining[..end];
                remaining = &remaining[end..];
            }
            remaining = remaining.trim_start();

            let mut parsed = Condition {
                field,
                op,
                folded_value: String::new(),
                number: 0.0,
                mode_mask: 0,
                status_mask: 0,
                exact,
            };
            let equality = matches!(op, Operator::Equal | Operator::NotEqual);

            if key == "unplayed" && value.is_empty() {
                parsed.op = Operator::Equal;
                parsed.number = 0.0;
            } else if value.is_empty() {
                return Self {
                    conditions: Vec::new(),
                    error: "请输入搜索条件的值".to_owned(),
                    search_id,
                };
            } else if matches!(field, Field::Mode | Field::Status) {
                if !equality {
                    return Self {
                        conditions: Vec::new(),
                        error: format!("字段 {key} 支持等于或不等于"),
                        search_id,
                    };
                }
                for item in value.split(',') {
                    let word = item.trim().to_ascii_lowercase();
                    if field == Field::Mode {
                        let Some(m) = mode_token(&word) else {
                            return Self {
                                conditions: Vec::new(),
                                error: format!("筛选值无效 {key}"),
                                search_id,
                            };
                        };
                        parsed.mode_mask |= 1u8 << m;
                    } else {
                        let Some(st) = status_token(&word) else {
                            return Self {
                                conditions: Vec::new(),
                                error: format!("筛选值无效 {key}"),
                                search_id,
                            };
                        };
                        parsed.status_mask |= 1u8 << st;
                    }
                }
            } else if field == Field::Played {
                if !equality {
                    return Self {
                        conditions: Vec::new(),
                        error: format!("字段 {key} 支持等于或不等于"),
                        search_id,
                    };
                }
                let word = value.to_ascii_lowercase();
                if matches!(word.as_str(), "true" | "yes" | "1") {
                    parsed.number = 1.0;
                } else if matches!(word.as_str(), "false" | "no" | "0") {
                    parsed.number = 0.0;
                } else {
                    return Self {
                        conditions: Vec::new(),
                        error: format!("字段 {key} 需要 yes 或 no"),
                        search_id,
                    };
                }
                if key == "unplayed" {
                    parsed.number = 1.0 - parsed.number;
                }
            } else if is_numeric_field(field) {
                let scalar = if matches!(field, Field::Length | Field::Drain) {
                    parse_duration_value(value)
                } else {
                    parse_number(value)
                };
                match scalar {
                    Some(v) if v >= 0.0 => parsed.number = v,
                    _ => {
                        return Self {
                            conditions: Vec::new(),
                            error: format!("字段 {key} 需要有效数值"),
                            search_id,
                        };
                    }
                }
            } else if !equality {
                return Self {
                    conditions: Vec::new(),
                    error: format!("字段 {key} 支持等于或不等于"),
                    search_id,
                };
            } else {
                parsed.folded_value = simple_casefold(value);
            }

            conditions.push(parsed);
        }

        Self {
            conditions,
            error: String::new(),
            search_id,
        }
    }

    fn matches_row(&self, row: &CandidateRow) -> bool {
        if !self.error.is_empty() {
            return false;
        }
        for term in &self.conditions {
            let selected = |contains: bool| -> bool {
                if term.op == Operator::NotEqual {
                    !contains
                } else {
                    contains
                }
            };
            let matched = match term.field {
                Field::Keyword => {
                    folded_matches(&row.title_f, &term.folded_value, term.exact)
                        || folded_matches(&row.title_unicode_f, &term.folded_value, term.exact)
                        || folded_matches(&row.artist_f, &term.folded_value, term.exact)
                        || folded_matches(&row.artist_unicode_f, &term.folded_value, term.exact)
                        || folded_matches(&row.creator_f, &term.folded_value, term.exact)
                        || folded_matches(&row.version_f, &term.folded_value, term.exact)
                        || folded_matches(&row.source_f, &term.folded_value, term.exact)
                        || folded_matches(&row.tags_f, &term.folded_value, term.exact)
                        || (self.search_id > 0
                            && (self.search_id == row.beatmap_id || self.search_id == row.set_id))
                }
                Field::Artist => selected(
                    folded_matches(&row.artist_f, &term.folded_value, term.exact)
                        || folded_matches(&row.artist_unicode_f, &term.folded_value, term.exact),
                ),
                Field::Title => selected(
                    folded_matches(&row.title_f, &term.folded_value, term.exact)
                        || folded_matches(&row.title_unicode_f, &term.folded_value, term.exact),
                ),
                Field::Creator => selected(folded_matches(
                    &row.creator_f,
                    &term.folded_value,
                    term.exact,
                )),
                Field::Difficulty => selected(folded_matches(
                    &row.version_f,
                    &term.folded_value,
                    term.exact,
                )),
                Field::Source => selected(folded_matches(
                    &row.source_f,
                    &term.folded_value,
                    term.exact,
                )),
                Field::Tags => {
                    selected(folded_matches(&row.tags_f, &term.folded_value, term.exact))
                }
                Field::Ar => numeric_matches(row.ar, term.op, term.number, 0.000001),
                Field::Cs => numeric_matches(row.cs, term.op, term.number, 0.000001),
                Field::Od => numeric_matches(row.od, term.op, term.number, 0.000001),
                Field::Hp => numeric_matches(row.hp, term.op, term.number, 0.000001),
                Field::Bpm => row.bpm > 0.0 && numeric_matches(row.bpm, term.op, term.number, 0.5),
                Field::Length => {
                    numeric_matches(row.length_seconds, term.op, term.number, 0.000001)
                }
                Field::Drain => numeric_matches(row.drain_seconds, term.op, term.number, 0.000001),
                Field::Keys => {
                    row.mode == 3 && numeric_matches(row.cs.round(), term.op, term.number, 0.0)
                }
                Field::Mode => selected(
                    (0..=3).contains(&row.mode) && (term.mode_mask & (1u8 << row.mode)) != 0,
                ),
                Field::Id => {
                    row.beatmap_id > 0
                        && numeric_matches(row.beatmap_id as f64, term.op, term.number, 0.0)
                }
                Field::SetId => {
                    row.set_id > 0 && numeric_matches(row.set_id as f64, term.op, term.number, 0.0)
                }
                Field::Stars => row
                    .stars
                    .map(|s| {
                        numeric_matches((s * 100.0).floor() / 100.0, term.op, term.number, 0.000001)
                    })
                    .unwrap_or(false),
                Field::Status => row
                    .status_code
                    .map(|code| selected(code <= 7 && (term.status_mask & (1u8 << code)) != 0))
                    .unwrap_or(false),
                Field::Played => row
                    .played
                    .map(|p| numeric_matches(if p { 1.0 } else { 0.0 }, term.op, term.number, 0.0))
                    .unwrap_or(false),
            };
            if !matched {
                return false;
            }
        }
        true
    }
}

fn is_numeric_field(field: Field) -> bool {
    matches!(
        field,
        Field::Ar
            | Field::Cs
            | Field::Od
            | Field::Hp
            | Field::Bpm
            | Field::Length
            | Field::Drain
            | Field::Keys
            | Field::Id
            | Field::SetId
            | Field::Stars
    )
}

#[inline]
fn numeric_matches(input: f64, op: Operator, boundary: f64, tolerance: f64) -> bool {
    match op {
        Operator::Equal => (input - boundary).abs() <= tolerance,
        Operator::NotEqual => (input - boundary).abs() > tolerance,
        Operator::Less => input < boundary - tolerance,
        Operator::LessEqual => input <= boundary + tolerance,
        Operator::Greater => input > boundary + tolerance,
        Operator::GreaterEqual => input >= boundary - tolerance,
    }
}

fn fts5_escape_phrase(folded: &str) -> String {
    let mut out = String::with_capacity(folded.len() + 2);
    out.push('"');
    for ch in folded.chars() {
        if ch == '"' {
            out.push('"');
        }
        out.push(ch);
    }
    out.push('"');
    out
}

fn push_numeric_sql(
    where_clauses: &mut Vec<String>,
    bind_values: &mut Vec<SqlValue>,
    column: &str,
    op: Operator,
    boundary: f64,
    tol: f64,
) {
    match op {
        Operator::Equal => {
            where_clauses.push(format!("{column} >= ? AND {column} <= ?"));
            bind_values.push(SqlValue::Real(boundary - tol));
            bind_values.push(SqlValue::Real(boundary + tol));
        }
        Operator::NotEqual => {
            where_clauses.push(format!("({column} < ? OR {column} > ?)"));
            bind_values.push(SqlValue::Real(boundary - tol));
            bind_values.push(SqlValue::Real(boundary + tol));
        }
        Operator::Less => {
            where_clauses.push(format!("{column} < ?"));
            bind_values.push(SqlValue::Real(boundary - tol));
        }
        Operator::LessEqual => {
            where_clauses.push(format!("{column} <= ?"));
            bind_values.push(SqlValue::Real(boundary + tol));
        }
        Operator::Greater => {
            where_clauses.push(format!("{column} > ?"));
            bind_values.push(SqlValue::Real(boundary + tol));
        }
        Operator::GreaterEqual => {
            where_clauses.push(format!("{column} >= ?"));
            bind_values.push(SqlValue::Real(boundary - tol));
        }
    }
}

struct CandidateRow {
    path: String,
    title_f: String,
    title_unicode_f: String,
    artist_f: String,
    artist_unicode_f: String,
    creator_f: String,
    version_f: String,
    source_f: String,
    tags_f: String,
    beatmap_id: i64,
    set_id: i64,
    mode: i32,
    ar: f64,
    cs: f64,
    od: f64,
    hp: f64,
    bpm: f64,
    length_seconds: f64,
    drain_seconds: f64,
    stars: Option<f64>,
    status_code: Option<u8>,
    played: Option<bool>,
}

/// Execute a parsed osu! query against an open read-only SQLite + FTS5 connection.
/// Uses FTS5 trigram index for positive text terms (>= 3 Unicode chars) and B-tree
/// indexes for mode/status/id/setid/numeric filters, then performs exact Rust verification
/// over the narrowed candidates for 100% parity with `LocalBeatmapQuery`.
pub fn execute_query(
    conn: &Connection,
    expression: &str,
    mode_filter: i32,
    status_filter: u8,
) -> Result<QueryOutput, String> {
    let parsed = ParsedQuery::parse(expression);
    if !parsed.error.is_empty() {
        return Ok(QueryOutput {
            paths: Vec::new(),
            error: parsed.error,
            used_fts: false,
        });
    }

    let mut fts_terms: Vec<String> = Vec::new();
    let mut where_clauses: Vec<String> = Vec::new();
    let mut bind_values: Vec<SqlValue> = Vec::new();
    let mut used_fts = false;

    if (0..=3).contains(&mode_filter) {
        where_clauses.push("b.mode = ?".to_owned());
        bind_values.push(SqlValue::Integer(mode_filter as i64));
    }
    if status_filter > 0 {
        where_clauses.push("b.status_code = ?".to_owned());
        bind_values.push(SqlValue::Integer(status_filter as i64));
    }

    let mut need_text_verify = false;
    let mut need_exact_verify = false;
    let mut need_title = false;
    let mut need_artist = false;
    let mut need_creator = false;
    let mut need_version = false;
    let mut need_source = false;
    let mut need_tags = false;

    for term in &parsed.conditions {
        match term.field {
            Field::Keyword => {
                need_text_verify = true;
                need_title = true;
                need_artist = true;
                need_creator = true;
                need_version = true;
                need_source = true;
                need_tags = true;
                if term.exact {
                    need_exact_verify = true;
                }
                let char_len = term.folded_value.chars().count();
                if char_len >= 3 && !term.folded_value.contains('\0') {
                    let phrase = fts5_escape_phrase(&term.folded_value);
                    if parsed.search_id > 0 {
                        used_fts = true;
                        where_clauses.push(
                            "(b.id IN (SELECT rowid FROM beatmaps_fts WHERE beatmaps_fts MATCH ?) \
                             OR b.beatmap_id = ? OR b.set_id = ?)"
                                .to_owned(),
                        );
                        bind_values.push(SqlValue::Text(phrase));
                        bind_values.push(SqlValue::Integer(parsed.search_id));
                        bind_values.push(SqlValue::Integer(parsed.search_id));
                    } else {
                        fts_terms.push(phrase);
                    }
                } else {
                    need_exact_verify = true;
                }
            }
            Field::Artist
            | Field::Title
            | Field::Creator
            | Field::Difficulty
            | Field::Source
            | Field::Tags => {
                need_text_verify = true;
                match term.field {
                    Field::Artist => need_artist = true,
                    Field::Title => need_title = true,
                    Field::Creator => need_creator = true,
                    Field::Difficulty => need_version = true,
                    Field::Source => need_source = true,
                    Field::Tags => need_tags = true,
                    _ => unreachable!(),
                }
                if term.op == Operator::NotEqual {
                    need_exact_verify = true;
                } else {
                    if term.exact {
                        need_exact_verify = true;
                    }
                    let char_len = term.folded_value.chars().count();
                    if char_len >= 3 && !term.folded_value.contains('\0') {
                        let phrase = fts5_escape_phrase(&term.folded_value);
                        let scoped = match term.field {
                            Field::Artist => format!("{{artist artist_unicode}} : {phrase}"),
                            Field::Title => format!("{{title title_unicode}} : {phrase}"),
                            Field::Creator => format!("creator : {phrase}"),
                            Field::Difficulty => format!("version : {phrase}"),
                            Field::Source => format!("source : {phrase}"),
                            Field::Tags => format!("tags : {phrase}"),
                            _ => unreachable!(),
                        };
                        fts_terms.push(scoped);
                    } else {
                        need_exact_verify = true;
                    }
                }
            }
            Field::Ar => push_numeric_sql(
                &mut where_clauses,
                &mut bind_values,
                "b.ar",
                term.op,
                term.number,
                0.000001,
            ),
            Field::Cs => push_numeric_sql(
                &mut where_clauses,
                &mut bind_values,
                "b.cs",
                term.op,
                term.number,
                0.000001,
            ),
            Field::Od => push_numeric_sql(
                &mut where_clauses,
                &mut bind_values,
                "b.od",
                term.op,
                term.number,
                0.000001,
            ),
            Field::Hp => push_numeric_sql(
                &mut where_clauses,
                &mut bind_values,
                "b.hp",
                term.op,
                term.number,
                0.000001,
            ),
            Field::Bpm => {
                where_clauses.push("b.bpm > 0".to_owned());
                push_numeric_sql(
                    &mut where_clauses,
                    &mut bind_values,
                    "b.bpm",
                    term.op,
                    term.number,
                    0.5,
                );
            }
            Field::Length => push_numeric_sql(
                &mut where_clauses,
                &mut bind_values,
                "b.length_seconds",
                term.op,
                term.number,
                0.000001,
            ),
            Field::Drain => push_numeric_sql(
                &mut where_clauses,
                &mut bind_values,
                "b.drain_seconds",
                term.op,
                term.number,
                0.000001,
            ),
            Field::Keys => {
                where_clauses.push("b.mode = 3".to_owned());
                // Conservative SQL range on cs; exact cs.round() verified in Rust.
                need_exact_verify = true;
                match term.op {
                    Operator::Equal => {
                        where_clauses.push("b.cs >= ? AND b.cs <= ?".to_owned());
                        bind_values.push(SqlValue::Real(term.number - 0.6));
                        bind_values.push(SqlValue::Real(term.number + 0.6));
                    }
                    Operator::Less | Operator::LessEqual => {
                        where_clauses.push("b.cs <= ?".to_owned());
                        bind_values.push(SqlValue::Real(term.number + 0.6));
                    }
                    Operator::Greater | Operator::GreaterEqual => {
                        where_clauses.push("b.cs >= ?".to_owned());
                        bind_values.push(SqlValue::Real(term.number - 0.6));
                    }
                    Operator::NotEqual => {}
                }
            }
            Field::Mode => {
                let mut modes: Vec<i64> = Vec::new();
                for m in 0..4u8 {
                    let in_mask = (term.mode_mask & (1u8 << m)) != 0;
                    if (term.op == Operator::Equal && in_mask)
                        || (term.op == Operator::NotEqual && !in_mask)
                    {
                        modes.push(m as i64);
                    }
                }
                if modes.is_empty() {
                    return Ok(QueryOutput {
                        paths: Vec::new(),
                        error: String::new(),
                        used_fts,
                    });
                }
                let placeholders = vec!["?"; modes.len()].join(",");
                where_clauses.push(format!("b.mode IN ({placeholders})"));
                for m in modes {
                    bind_values.push(SqlValue::Integer(m));
                }
            }
            Field::Id => {
                where_clauses.push("b.beatmap_id > 0".to_owned());
                push_numeric_sql(
                    &mut where_clauses,
                    &mut bind_values,
                    "b.beatmap_id",
                    term.op,
                    term.number,
                    0.0,
                );
            }
            Field::SetId => {
                where_clauses.push("b.set_id > 0".to_owned());
                push_numeric_sql(
                    &mut where_clauses,
                    &mut bind_values,
                    "b.set_id",
                    term.op,
                    term.number,
                    0.0,
                );
            }
            Field::Stars => {
                where_clauses.push("b.stars IS NOT NULL".to_owned());
                // Conservative SQL range on stars; exact floor(stars*100)/100 verified in Rust.
                need_exact_verify = true;
                match term.op {
                    Operator::Equal => {
                        where_clauses.push("b.stars >= ? AND b.stars <= ?".to_owned());
                        bind_values.push(SqlValue::Real(term.number - 0.02));
                        bind_values.push(SqlValue::Real(term.number + 0.02));
                    }
                    Operator::Less | Operator::LessEqual => {
                        where_clauses.push("b.stars <= ?".to_owned());
                        bind_values.push(SqlValue::Real(term.number + 0.02));
                    }
                    Operator::Greater | Operator::GreaterEqual => {
                        where_clauses.push("b.stars >= ?".to_owned());
                        bind_values.push(SqlValue::Real(term.number - 0.02));
                    }
                    Operator::NotEqual => {}
                }
            }
            Field::Status => {
                where_clauses.push("b.status_code IS NOT NULL".to_owned());
                let mut codes: Vec<i64> = Vec::new();
                for c in 1..=7u8 {
                    let in_mask = (term.status_mask & (1u8 << c)) != 0;
                    if (term.op == Operator::Equal && in_mask)
                        || (term.op == Operator::NotEqual && !in_mask)
                    {
                        codes.push(c as i64);
                    }
                }
                if codes.is_empty() {
                    return Ok(QueryOutput {
                        paths: Vec::new(),
                        error: String::new(),
                        used_fts,
                    });
                }
                let placeholders = vec!["?"; codes.len()].join(",");
                where_clauses.push(format!("b.status_code IN ({placeholders})"));
                for c in codes {
                    bind_values.push(SqlValue::Integer(c));
                }
            }
            Field::Played => {
                where_clauses.push("b.played IS NOT NULL".to_owned());
                let target = if term.number >= 0.5 { 1i64 } else { 0i64 };
                if term.op == Operator::Equal {
                    where_clauses.push("b.played = ?".to_owned());
                } else {
                    where_clauses.push("b.played != ?".to_owned());
                }
                bind_values.push(SqlValue::Integer(target));
            }
        }
    }

    let mut sql = String::new();
    let mut final_binds: Vec<SqlValue> = Vec::new();

    let need_post_filter = need_exact_verify || need_text_verify;

    if need_post_filter {
        let title_col = if need_title {
            "b.title, b.title_unicode"
        } else {
            "'', ''"
        };
        let artist_col = if need_artist {
            "b.artist, b.artist_unicode"
        } else {
            "'', ''"
        };
        let creator_col = if need_creator { "b.creator" } else { "''" };
        let version_col = if need_version { "b.version" } else { "''" };
        let source_col = if need_source { "b.source" } else { "''" };
        let tags_col = if need_tags { "b.tags" } else { "''" };
        sql.push_str(&format!(
            "SELECT b.path, {title_col}, {artist_col}, \
             {creator_col}, {version_col}, {source_col}, {tags_col}, b.beatmap_id, b.set_id, b.mode, \
             b.ar, b.cs, b.od, b.hp, b.bpm, b.length_seconds, b.drain_seconds, \
             b.stars, b.status_code, b.played FROM beatmaps b"
        ));
    } else {
        sql.push_str("SELECT b.path FROM beatmaps b");
    }

    if !fts_terms.is_empty() {
        used_fts = true;
        let combined_fts = if fts_terms.len() == 1 {
            fts_terms.remove(0)
        } else {
            fts_terms
                .into_iter()
                .map(|t| format!("({t})"))
                .collect::<Vec<_>>()
                .join(" AND ")
        };
        sql.push_str(" JOIN beatmaps_fts ON beatmaps_fts.rowid = b.id");
        let mut all_where = Vec::with_capacity(where_clauses.len() + 1);
        all_where.push("beatmaps_fts MATCH ?".to_owned());
        all_where.extend(where_clauses);
        final_binds.push(SqlValue::Text(combined_fts));
        final_binds.extend(bind_values);
        sql.push_str(" WHERE ");
        sql.push_str(&all_where.join(" AND "));
    } else if !where_clauses.is_empty() {
        final_binds.extend(bind_values);
        sql.push_str(" WHERE ");
        sql.push_str(&where_clauses.join(" AND "));
    }

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let mut paths = Vec::new();

    if !need_post_filter {
        let mut rows = stmt
            .query(rusqlite::params_from_iter(final_binds.iter()))
            .map_err(|e| e.to_string())?;
        while let Some(r) = rows.next().map_err(|e| e.to_string())? {
            let p: String = r.get(0).map_err(|e| e.to_string())?;
            paths.push(p);
        }
        return Ok(QueryOutput {
            paths,
            error: String::new(),
            used_fts,
        });
    }

    let mut rows = stmt
        .query(rusqlite::params_from_iter(final_binds.iter()))
        .map_err(|e| e.to_string())?;
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let candidate = CandidateRow {
            path: r.get(0).map_err(|e| e.to_string())?,
            title_f: if need_title {
                simple_casefold(&r.get::<_, String>(1).map_err(|e| e.to_string())?)
            } else {
                String::new()
            },
            title_unicode_f: if need_title {
                simple_casefold(&r.get::<_, String>(2).map_err(|e| e.to_string())?)
            } else {
                String::new()
            },
            artist_f: if need_artist {
                simple_casefold(&r.get::<_, String>(3).map_err(|e| e.to_string())?)
            } else {
                String::new()
            },
            artist_unicode_f: if need_artist {
                simple_casefold(&r.get::<_, String>(4).map_err(|e| e.to_string())?)
            } else {
                String::new()
            },
            creator_f: if need_creator {
                simple_casefold(&r.get::<_, String>(5).map_err(|e| e.to_string())?)
            } else {
                String::new()
            },
            version_f: if need_version {
                simple_casefold(&r.get::<_, String>(6).map_err(|e| e.to_string())?)
            } else {
                String::new()
            },
            source_f: if need_source {
                simple_casefold(&r.get::<_, String>(7).map_err(|e| e.to_string())?)
            } else {
                String::new()
            },
            tags_f: if need_tags {
                simple_casefold(&r.get::<_, String>(8).map_err(|e| e.to_string())?)
            } else {
                String::new()
            },
            beatmap_id: r.get(9).map_err(|e| e.to_string())?,
            set_id: r.get(10).map_err(|e| e.to_string())?,
            mode: r.get(11).map_err(|e| e.to_string())?,
            ar: r.get(12).map_err(|e| e.to_string())?,
            cs: r.get(13).map_err(|e| e.to_string())?,
            od: r.get(14).map_err(|e| e.to_string())?,
            hp: r.get(15).map_err(|e| e.to_string())?,
            bpm: r.get(16).map_err(|e| e.to_string())?,
            length_seconds: r.get(17).map_err(|e| e.to_string())?,
            drain_seconds: r.get(18).map_err(|e| e.to_string())?,
            stars: r.get(19).map_err(|e| e.to_string())?,
            status_code: r
                .get::<_, Option<i64>>(20)
                .map_err(|e| e.to_string())?
                .and_then(|v| u8::try_from(v).ok()),
            played: r
                .get::<_, Option<i64>>(21)
                .map_err(|e| e.to_string())?
                .map(|v| v != 0),
        };
        if parsed.matches_row(&candidate) {
            paths.push(candidate.path);
        }
    }

    Ok(QueryOutput {
        paths,
        error: String::new(),
        used_fts,
    })
}

/// Evaluate the exact same osu! query expression in-memory over `DifficultyRow` slices
/// when a SQLite FTS5 reader is temporarily unavailable (e.g., during cold-scan preview
/// or when scanning inside `data_root`).
pub fn execute_query_over_rows<'a>(
    rows: impl Iterator<Item = &'a DifficultyRow>,
    expression: &str,
    mode_filter: i32,
    status_filter: u8,
) -> QueryOutput {
    let parsed = ParsedQuery::parse(expression);
    if !parsed.error.is_empty() {
        return QueryOutput {
            paths: Vec::new(),
            error: parsed.error,
            used_fts: false,
        };
    }

    let mut need_title = false;
    let mut need_artist = false;
    let mut need_creator = false;
    let mut need_version = false;
    let mut need_source = false;
    let mut need_tags = false;
    for term in &parsed.conditions {
        match term.field {
            Field::Keyword => {
                need_title = true;
                need_artist = true;
                need_creator = true;
                need_version = true;
                need_source = true;
                need_tags = true;
            }
            Field::Title => need_title = true,
            Field::Artist => need_artist = true,
            Field::Creator => need_creator = true,
            Field::Difficulty => need_version = true,
            Field::Source => need_source = true,
            Field::Tags => need_tags = true,
            _ => {}
        }
    }

    let mut paths = Vec::new();
    for row in rows {
        if (0..=3).contains(&mode_filter) && row.mode != mode_filter {
            continue;
        }
        if status_filter > 0 && row.status_code != status_filter {
            continue;
        }
        if parsed.conditions.is_empty() {
            paths.push(row.path.clone());
            continue;
        }
        let candidate = CandidateRow {
            path: String::new(),
            title_f: if need_title {
                simple_casefold(&row.title)
            } else {
                String::new()
            },
            title_unicode_f: if need_title {
                simple_casefold(&row.title_unicode)
            } else {
                String::new()
            },
            artist_f: if need_artist {
                simple_casefold(&row.artist)
            } else {
                String::new()
            },
            artist_unicode_f: if need_artist {
                simple_casefold(&row.artist_unicode)
            } else {
                String::new()
            },
            creator_f: if need_creator {
                simple_casefold(&row.creator)
            } else {
                String::new()
            },
            version_f: if need_version {
                simple_casefold(&row.version)
            } else {
                String::new()
            },
            source_f: if need_source {
                simple_casefold(&row.source)
            } else {
                String::new()
            },
            tags_f: if need_tags {
                simple_casefold(&row.tags)
            } else {
                String::new()
            },
            beatmap_id: row.beatmap_id,
            set_id: row.set_id,
            mode: row.mode,
            ar: row.ar,
            cs: row.cs,
            od: row.od,
            hp: row.hp,
            bpm: row.bpm,
            length_seconds: row.length_seconds,
            drain_seconds: row.drain_seconds,
            stars: row.stars,
            status_code: if row.status_code == 0 {
                None
            } else {
                Some(row.status_code)
            },
            played: row.played,
        };
        if parsed.matches_row(&candidate) {
            paths.push(row.path.clone());
        }
    }

    QueryOutput {
        paths,
        error: String::new(),
        used_fts: false,
    }
}

#[cfg(test)]
mod tests {
    use super::super::db::{open_readonly_validated, sync_database, DbDelta, DbLoadState};
    use super::super::parser::DifficultyRow;
    use super::*;

    fn sample_row() -> DifficultyRow {
        let mut row = DifficultyRow::new(
            "set/map.osu".into(),
            "C:/Songs/set/map.osu".into(),
            "C:/Songs/set".into(),
        );
        row.title = "City Lights".into();
        row.title_unicode = "城市灯光 Café \u{017F}ong \u{212A}elvin".into();
        row.artist = "Sound Team".into();
        row.creator = "Mapper".into();
        row.version = "Insane".into();
        row.mode = 3;
        row.set_id = 42;
        row.beatmap_id = 301;
        row.cs = 4.0;
        row.ar = 9.3;
        row.bpm = 180.0001;
        row.length_seconds = 150.0;
        row.drain_seconds = 130.0;
        row.stars = Some(5.239);
        row.status_code = 4; // ranked
        row.played = Some(false);
        row
    }

    #[test]
    fn fts5_query_parity_and_trigram_acceleration() {
        let tmp = std::env::temp_dir().join(format!("hsb_fts_test_{}.idx", std::process::id()));
        let _ = std::fs::remove_file(&tmp);
        let rows = vec![sample_row()];
        let delta = DbDelta {
            inserted: vec![],
            updated: vec![],
            meta_updated: vec![],
            deleted_ids: vec![],
        };
        let wrote = sync_database(
            &tmp,
            "C:/Songs",
            DbLoadState::Missing,
            &rows,
            &delta,
            || false,
        )
        .expect("sync failed");
        assert!(wrote);

        let conn = open_readonly_validated(&tmp, "C:/Songs").expect("open db");

        let check = |expr: &str| -> QueryOutput {
            execute_query(&conn, expr, -1, 0).expect("query failed")
        };

        let r1 = check(
            r#"城市灯光 author:mapper artist="sound team"! diff:insane ar>=9 ar<9.5 bpm=180"#,
        );
        assert!(r1.error.is_empty());
        assert!(r1.used_fts);
        assert_eq!(r1.paths.len(), 1);

        let r2 = check(
            r#"mode=mania keys=4 length=2:30 length<=2m30s drain>2m star=5.23 status=r,l unplayed="#,
        );
        assert!(r2.error.is_empty());
        assert_eq!(r2.paths.len(), 1);

        let r3 = check("301");
        assert!(r3.used_fts);
        assert_eq!(r3.paths.len(), 1);

        let r4 = check("42");
        assert_eq!(r4.paths.len(), 1);

        let r5 = check("song");
        assert!(r5.used_fts);
        assert_eq!(r5.paths.len(), 1);

        let r6 = check("kelvin");
        assert!(r6.used_fts);
        assert_eq!(r6.paths.len(), 1);

        let r7 = check("CAFÉ");
        assert!(r7.used_fts);
        assert_eq!(r7.paths.len(), 1);

        assert_eq!(check("title!=城市灯光").paths.len(), 0);
        assert_eq!(check("777").paths.len(), 0);
        assert!(!check(r#"title="bad"#).error.is_empty());

        // Exact-match field filter should also leverage FTS5 trigram pre-filtering.
        let r_exact = check(r#"artist="sound team"!"#);
        assert!(r_exact.used_fts);
        assert_eq!(r_exact.paths.len(), 1);
        assert_eq!(check(r#"artist="sound"!"#).paths.len(), 0);

        // Short (< 3 char) terms fall back cleanly without FTS5 errors.
        assert_eq!(check("灯").paths.len(), 1);
        assert_eq!(check("城市").paths.len(), 1);

        // FTS5 special operator syntax inside search text must not error or inject.
        assert_eq!(check("AND").paths.len(), 0);
        assert_eq!(check("a-b:c*").paths.len(), 0);

        drop(conn);
        let _ = std::fs::remove_file(&tmp);
    }
}
