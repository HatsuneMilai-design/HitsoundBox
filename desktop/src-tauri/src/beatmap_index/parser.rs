use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

use md5::{Digest, Md5};

use super::casefold::{normalize_nfc, simple_casefold};

pub const MAX_BEATMAP_BYTES: usize = 32 * 1024 * 1024;
const NO_TIME: f64 = f64::INFINITY;

#[derive(Clone, Debug)]
pub struct DifficultyRow {
    pub relative_path: String,
    pub path: String,
    pub audio_path: String,
    pub background_path: String,
    pub folder: String,
    pub set_key: String,
    pub title: String,
    pub title_unicode: String,
    pub artist: String,
    pub artist_unicode: String,
    pub creator: String,
    pub version: String,
    pub source: String,
    pub tags: String,
    pub beatmap_id: i64,
    pub set_id: i64,
    pub mode: i32,
    pub ar: f64,
    pub cs: f64,
    pub od: f64,
    pub hp: f64,
    pub bpm: f64,
    pub bpm_min: f64,
    pub bpm_max: f64,
    pub length_seconds: f64,
    pub drain_seconds: f64,
    pub added_ms: Option<i64>,
    pub has_modified: bool,
    pub stars: Option<f64>,
    pub status_code: u8,
    pub played: Option<bool>,
    pub size: i64,
    pub modified_ms: i64,
    pub md5: [u8; 16],
}

impl DifficultyRow {
    pub fn new(relative_path: String, path: String, folder: String) -> Self {
        Self {
            relative_path,
            path,
            audio_path: String::new(),
            background_path: String::new(),
            folder,
            set_key: String::new(),
            title: String::new(),
            title_unicode: String::new(),
            artist: String::new(),
            artist_unicode: String::new(),
            creator: String::new(),
            version: String::new(),
            source: String::new(),
            tags: String::new(),
            beatmap_id: -1,
            set_id: -1,
            mode: 0,
            ar: 5.0,
            cs: 5.0,
            od: 5.0,
            hp: 5.0,
            bpm: 0.0,
            bpm_min: 0.0,
            bpm_max: 0.0,
            length_seconds: 0.0,
            drain_seconds: 0.0,
            added_ms: None,
            has_modified: false,
            stars: None,
            status_code: 0,
            played: None,
            size: 0,
            modified_ms: 0,
            md5: [0u8; 16],
        }
    }
}

#[inline]
pub fn parse_number(text: &str) -> Option<f64> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let val = trimmed.parse::<f64>().ok()?;
    if val.is_finite() {
        Some(val)
    } else {
        None
    }
}

#[inline]
fn parse_timestamp(text: &str) -> Option<f64> {
    let val = parse_number(text)?;
    if val.abs() <= 2_147_483_647.0 {
        Some(val)
    } else {
        None
    }
}

#[inline]
pub fn parse_online_id(text: &str) -> i64 {
    match text.trim().parse::<i64>() {
        Ok(val) if val > 0 && val <= i32::MAX as i64 => val,
        _ => -1,
    }
}

#[inline]
fn fields_of(line: &str) -> [&str; 8] {
    let mut fields = [""; 8];
    for (i, part) in line.split(',').take(8).enumerate() {
        fields[i] = part.trim();
    }
    fields
}

#[inline]
fn unquote(value: &str) -> &str {
    let bytes = value.as_bytes();
    if bytes.len() >= 2 && bytes[0] == b'"' && bytes[bytes.len() - 1] == b'"' {
        &value[1..value.len() - 1]
    } else {
        value
    }
}

/// Cleanly join `folder` and `relative` matching `QDir::cleanPath(QDir(folder).filePath(name))`,
/// rejecting absolute paths, drive letters, and `..` traversal segments.
pub fn local_reference(folder: &str, filename: &str) -> String {
    let stripped = unquote(filename.trim());
    if stripped.is_empty() {
        return String::new();
    }
    let normalized = if stripped.contains('\\') {
        stripped.replace('\\', "/")
    } else {
        stripped.to_owned()
    };
    if normalized.contains(':') || normalized.starts_with('/') {
        return String::new();
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in normalized.split('/') {
        if seg == ".." {
            return String::new();
        }
        if !seg.is_empty() && seg != "." {
            parts.push(seg);
        }
    }
    let base = folder.trim_end_matches('/');
    if parts.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(base.len() + 1 + normalized.len());
    out.push_str(base);
    for seg in parts {
        out.push('/');
        out.push_str(seg);
    }
    out
}

fn background_name(line: &str) -> &str {
    let Some(type_end) = line.find(',') else {
        return "";
    };
    let kind = line[..type_end].trim();
    if kind != "0" && kind != "Background" {
        return "";
    }
    let after_type = &line[type_end + 1..];
    let Some(start_end) = after_type.find(',') else {
        return "";
    };
    let rest = after_type[start_end + 1..].trim();
    if let Some(after_quote) = rest.strip_prefix('"') {
        match after_quote.find('"') {
            Some(end) => &after_quote[..end],
            None => "",
        }
    } else {
        match rest.find(',') {
            Some(end) => &rest[..end],
            None => rest,
        }
    }
}

#[derive(Clone, Copy)]
struct TimingPoint {
    time: f64,
    beat_length: f64,
    red: bool,
}

#[derive(Clone, Copy)]
struct SliderExtent {
    time: f64,
    pixel_length: f64,
    spans: i32,
}

struct PlayTime {
    points: Vec<TimingPoint>,
    sliders: Vec<SliderExtent>,
    breaks: Vec<(f64, f64)>,
    first: f64,
    last: f64,
}

impl PlayTime {
    fn new() -> Self {
        Self {
            points: Vec::new(),
            sliders: Vec::new(),
            breaks: Vec::new(),
            first: NO_TIME,
            last: -NO_TIME,
        }
    }

    fn add_timing(&mut self, line: &str) {
        let fields = fields_of(line);
        let Some(time) = parse_timestamp(fields[0]) else {
            return;
        };
        let Some(beat_length) = parse_number(fields[1]) else {
            return;
        };
        if beat_length == 0.0 {
            return;
        }
        let red = if fields[6].is_empty() {
            beat_length > 0.0
        } else {
            fields[6] == "1"
        };
        if (red && (0.001..=2_147_483_647.0).contains(&beat_length)) || (!red && beat_length < 0.0)
        {
            self.points.push(TimingPoint {
                time,
                beat_length,
                red,
            });
        }
    }

    fn add_object(&mut self, line: &str) {
        let fields = fields_of(line);
        let Some(start) = parse_timestamp(fields[2]) else {
            return;
        };
        let Ok(kind) = fields[3].parse::<i32>() else {
            return;
        };
        if (kind & (1 | 2 | 8 | 128)) == 0 {
            return;
        }
        let mut end = start;
        if (kind & (8 | 128)) != 0 {
            let end_field = match fields[5].find(':') {
                Some(colon) => &fields[5][..colon],
                None => fields[5],
            };
            if let Some(t) = parse_timestamp(end_field) {
                end = end.max(t);
            }
        } else if (kind & 2) != 0 {
            if let Some(pixels) = parse_number(fields[7]) {
                let spans = fields[6].parse::<i32>().unwrap_or(0);
                if pixels > 0.0 && spans > 0 {
                    self.sliders.push(SliderExtent {
                        time: start,
                        pixel_length: pixels,
                        spans: spans.min(9000),
                    });
                }
            }
        }
        self.first = self.first.min(start);
        self.last = self.last.max(end);
    }

    fn add_break(&mut self, line: &str) {
        if !line.starts_with("2,") && !line.starts_with("Break,") {
            return;
        }
        let fields = fields_of(line);
        let Some(start) = parse_timestamp(fields[1]) else {
            return;
        };
        let Some(end) = parse_timestamp(fields[2]) else {
            return;
        };
        if end > start {
            self.breaks.push((start, end));
        }
    }

    fn apply(mut self, row: &mut DifficultyRow, slider_multiplier: f64) {
        self.points.sort_by(|a, b| a.time.total_cmp(&b.time));
        if self.first != NO_TIME {
            self.add_slider_ends(slider_multiplier);
            row.length_seconds = (self.last - self.first).max(0.0) / 1000.0;
            let brk = self.break_time();
            row.drain_seconds = (self.last - self.first - brk).max(0.0) / 1000.0;
        }
        self.set_bpm(row);
    }

    fn add_slider_ends(&mut self, slider_multiplier: f64) {
        if self.sliders.is_empty() {
            return;
        }
        self.sliders.sort_by(|a, b| a.time.total_cmp(&b.time));
        let mut beat_length = self
            .points
            .iter()
            .find(|p| p.red)
            .map(|p| p.beat_length)
            .unwrap_or(500.0);
        let mut sv = 1.0_f64;
        let mut idx = 0usize;
        for slider in &self.sliders {
            while idx < self.points.len() && self.points[idx].time <= slider.time {
                let p = self.points[idx];
                if p.red {
                    beat_length = p.beat_length;
                    sv = 1.0;
                } else {
                    sv = (-100.0 / p.beat_length).clamp(0.1, 10.0);
                }
                idx += 1;
            }
            let end = slider.time
                + slider.pixel_length * (slider.spans as f64) * beat_length
                    / (100.0 * slider_multiplier * sv);
            if end.is_finite() && end <= 2_147_483_647.0 {
                self.last = self.last.max(end);
            }
        }
    }

    fn break_time(&mut self) -> f64 {
        self.breaks
            .sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
        let mut previous_end = self.first;
        let mut total = 0.0;
        for &(from, to) in &self.breaks {
            let clipped_end = to.min(self.last);
            let clipped_start = from.max(previous_end);
            total += (clipped_end - clipped_start).max(0.0);
            previous_end = previous_end.max(clipped_end);
        }
        total
    }

    fn set_bpm(&self, row: &mut DifficultyRow) {
        let tempos: Vec<TimingPoint> = self.points.iter().copied().filter(|p| p.red).collect();
        if tempos.is_empty() {
            return;
        }
        let mut duration_by_tempo: HashMap<i64, f64> = HashMap::with_capacity(tempos.len());
        let mut min_beat_length = NO_TIME;
        let mut max_beat_length = 0.0_f64;
        let final_time = if self.first == NO_TIME {
            tempos[tempos.len() - 1].time
        } else {
            self.last
        };
        for (i, tempo) in tempos.iter().enumerate() {
            min_beat_length = min_beat_length.min(tempo.beat_length);
            max_beat_length = max_beat_length.max(tempo.beat_length);
            let begin = if i == 0 { 0.0 } else { tempo.time };
            let end = if i + 1 < tempos.len() {
                final_time.min(tempos[i + 1].time)
            } else {
                final_time
            };
            let key = (tempo.beat_length * 1000.0).round() as i64;
            *duration_by_tempo.entry(key).or_insert(0.0) += (end - begin).max(0.0);
        }
        let mut best_duration = -1.0_f64;
        let mut representative = tempos[0].beat_length;
        for tempo in &tempos {
            let rounded = (tempo.beat_length * 1000.0).round() as i64;
            let duration = duration_by_tempo.get(&rounded).copied().unwrap_or(0.0);
            if duration <= best_duration {
                continue;
            }
            best_duration = duration;
            representative = (rounded as f64) / 1000.0;
        }
        row.bpm_min = 60_000.0 / max_beat_length;
        row.bpm_max = 60_000.0 / min_beat_length;
        row.bpm = 60_000.0 / representative.clamp(min_beat_length, max_beat_length);
    }
}

fn set_metadata(row: &mut DifficultyRow, key: &str, value: &str) {
    match key {
        "Title" => row.title = normalize_nfc(value),
        "TitleUnicode" => row.title_unicode = normalize_nfc(value),
        "Artist" => row.artist = normalize_nfc(value),
        "ArtistUnicode" => row.artist_unicode = normalize_nfc(value),
        "Creator" => row.creator = normalize_nfc(value),
        "Version" => row.version = normalize_nfc(value),
        "Source" => row.source = normalize_nfc(value),
        "Tags" => row.tags = normalize_nfc(value),
        "BeatmapID" => row.beatmap_id = parse_online_id(value),
        "BeatmapSetID" => row.set_id = parse_online_id(value),
        _ => {}
    }
}

pub fn group_key(row: &DifficultyRow) -> String {
    if row.set_id > 0 {
        return format!("{}\n{}", row.folder, row.set_id);
    }
    let title = if row.title.is_empty() {
        row.title_unicode.as_str()
    } else {
        row.title.as_str()
    };
    let artist = if row.artist.is_empty() {
        row.artist_unicode.as_str()
    } else {
        row.artist.as_str()
    };
    format!(
        "{}\n{}\n{}\n{}\n{}",
        row.folder,
        simple_casefold(title),
        simple_casefold(artist),
        simple_casefold(&row.creator),
        simple_casefold(&row.audio_path)
    )
}

fn complete_base_name(path: &str) -> &str {
    let file_name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    match file_name.rfind('.') {
        Some(dot) => &file_name[..dot],
        None => file_name,
    }
}

pub fn stable_cache_path(relative_path: &str) -> String {
    let normalized = if relative_path.contains('\\') {
        relative_path.replace('\\', "/")
    } else {
        relative_path.to_owned()
    };
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.contains(':')
        || normalized.contains('\0')
    {
        return String::new();
    }
    let lower_suffix = normalized
        .len()
        .checked_sub(4)
        .map(|i| normalized.as_bytes()[i..].eq_ignore_ascii_case(b".osu"))
        .unwrap_or(false);
    if !lower_suffix {
        return String::new();
    }
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return String::new();
        }
    }
    #[cfg(windows)]
    {
        simple_casefold(&normalized)
    }
    #[cfg(not(windows))]
    {
        normalized
    }
}

pub fn compute_md5(bytes: &[u8]) -> [u8; 16] {
    Md5::digest(bytes).into()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Section {
    Other,
    General,
    Metadata,
    Difficulty,
    Events,
    TimingPoints,
    HitObjects,
}

fn section_for(name: &str) -> Section {
    match name {
        "[General]" => Section::General,
        "[Metadata]" => Section::Metadata,
        "[Difficulty]" => Section::Difficulty,
        "[Events]" => Section::Events,
        "[TimingPoints]" => Section::TimingPoints,
        "[HitObjects]" => Section::HitObjects,
        _ => Section::Other,
    }
}

/// Parse an `.osu` beatmap buffer into `row`. Returns `false` if invalid or cancelled.
pub fn parse_beatmap_bytes(
    row: &mut DifficultyRow,
    bytes: &[u8],
    cancelled: Option<&AtomicBool>,
) -> bool {
    if bytes.len() > MAX_BEATMAP_BYTES {
        return false;
    }
    let body = String::from_utf8_lossy(bytes);
    let mut section = Section::Other;
    let mut header = false;
    let mut has_ar = false;
    let mut slider_multiplier = 1.4_f64;
    let mut line_count: usize = 0;
    let mut play_time = PlayTime::new();

    for raw_line in body.split('\n') {
        line_count += 1;
        if (line_count & 1023) == 0 {
            if let Some(flag) = cancelled {
                if flag.load(Ordering::Relaxed) {
                    return false;
                }
            }
        }
        let raw = if line_count == 1 {
            raw_line.strip_prefix('\u{feff}').unwrap_or(raw_line)
        } else {
            raw_line
        };
        let line = raw.trim();
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        if !header {
            const PREFIX: &str = "osu file format v";
            let Some(rest) = line.strip_prefix(PREFIX) else {
                return false;
            };
            let Ok(ver) = rest.parse::<i32>() else {
                return false;
            };
            if ver <= 0 {
                return false;
            }
            header = true;
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = section_for(line);
            continue;
        }
        match section {
            Section::Other => {}
            Section::Events => {
                play_time.add_break(line);
                if row.background_path.is_empty() {
                    let bg = background_name(line);
                    if !bg.is_empty() {
                        row.background_path = local_reference(&row.folder, bg);
                    }
                }
            }
            Section::TimingPoints => play_time.add_timing(line),
            Section::HitObjects => play_time.add_object(line),
            Section::General | Section::Metadata | Section::Difficulty => {
                let Some(colon) = line.find(':') else {
                    continue;
                };
                if colon < 1 {
                    continue;
                }
                let key = line[..colon].trim();
                let value = line[colon + 1..].trim();
                match section {
                    Section::General => {
                        if key == "AudioFilename" {
                            row.audio_path = local_reference(&row.folder, value);
                        } else if key == "Mode" {
                            let Ok(m) = value.parse::<i32>() else {
                                return false;
                            };
                            if !(0..=3).contains(&m) {
                                return false;
                            }
                            row.mode = m;
                        }
                    }
                    Section::Metadata => set_metadata(row, key, value),
                    Section::Difficulty => {
                        if let Some(parsed) = parse_number(value) {
                            let diff = parsed.clamp(0.0, 10.0);
                            match key {
                                "ApproachRate" => {
                                    row.ar = diff;
                                    has_ar = true;
                                }
                                "CircleSize" => row.cs = diff,
                                "OverallDifficulty" => row.od = diff,
                                "HPDrainRate" => row.hp = diff,
                                "SliderMultiplier" => slider_multiplier = parsed.clamp(0.4, 3.6),
                                _ => {}
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    if !header {
        return false;
    }
    if !has_ar {
        row.ar = row.od;
    }
    play_time.apply(row, slider_multiplier);
    if row.title.is_empty() && row.title_unicode.is_empty() {
        row.title = complete_base_name(&row.path).to_owned();
    }
    row.set_key = group_key(row);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const STANDARD: &[u8] = b"\xef\xbb\xbfosu file format v14\r\n\
[General]\r\nAudioFilename: song.mp3\r\n\
[Metadata]\r\nTitle: City Lights\r\nTitleUnicode: \xe5\x9f\x8e\xe5\xb8\x82\xe7\x81\xaf\xe5\x85\x89\r\n\
Artist: Sound Team\r\nArtistUnicode: \xe5\xa3\xb0\xe9\x9f\xb3\xe5\x9b\xa2\xe9\x98\x9f\r\nCreator: Mapper\r\nVersion: Insane\n\
BeatmapID:301\r\nBeatmapSetID:42\r\nSource: Rhythm Game\r\nTags: electronic test\r\n\
[Difficulty]\r\nCircleSize:4\r\nOverallDifficulty:7\r\nHPDrainRate:5\r\nSliderMultiplier:1.4\r\n\
[Events]\r\n0,0,\"cover, art.jpg\",0,0\r\n2,2000,3500\r\nBreak,3000,4000\r\n\
[TimingPoints]\r\n0,250,4,1,0,90,1,0\r\n3000,500,4,1,0,90,1,0\r\n8000,-50,4,1,0,90,0,0\r\n\
[HitObjects]\r\n256,192,1000,1,0,0:0:0:0:\r\n100,200,9000,2,0,L|150:250,2,280\r\n";

    #[test]
    fn parses_standard_beatmap_parity() {
        let mut row = DifficultyRow::new(
            "Group/Set/standard.OSU".into(),
            "C:/Songs/Group/Set/standard.OSU".into(),
            "C:/Songs/Group/Set".into(),
        );
        assert!(parse_beatmap_bytes(&mut row, STANDARD, None));
        assert_eq!(row.beatmap_id, 301);
        assert_eq!(row.set_id, 42);
        assert_eq!(row.title, "City Lights");
        assert_eq!(row.title_unicode, "城市灯光");
        assert_eq!(row.artist_unicode, "声音团队");
        assert_eq!(row.ar, 7.0);
        assert_eq!(row.bpm, 120.0);
        assert_eq!(row.bpm_min, 120.0);
        assert_eq!(row.bpm_max, 240.0);
        assert_eq!(row.length_seconds, 9.0);
        assert_eq!(row.drain_seconds, 7.0);
        assert_eq!(row.audio_path, "C:/Songs/Group/Set/song.mp3");
        assert_eq!(row.background_path, "C:/Songs/Group/Set/cover, art.jpg");
    }

    #[test]
    fn rejects_traversal_media_references() {
        assert_eq!(local_reference("C:/Songs/Set", "../../music.mp3"), "");
        assert_eq!(
            local_reference("C:/Songs/Set", "\"../other-cover.jpg\""),
            ""
        );
        assert_eq!(local_reference("C:/Songs/Set", "C:/Windows/win.ini"), "");
        assert_eq!(local_reference("C:/Songs/Set", "."), "");
        assert_eq!(
            local_reference("C:/Songs/Set", "sub\\bg.png"),
            "C:/Songs/Set/sub/bg.png"
        );
    }

    #[test]
    fn parses_bom_with_leading_blank_line_or_spaces() {
        for sample in [
            "\u{feff}\nosu file format v14\n[Metadata]\nTitle: BomBlank\n",
            "\u{feff}   osu file format v14\n[Metadata]\nTitle: BomSpaces\n",
        ] {
            let mut row = DifficultyRow::new(
                "set/m.osu".into(),
                "C:/Songs/set/m.osu".into(),
                "C:/Songs/set".into(),
            );
            assert!(parse_beatmap_bytes(&mut row, sample.as_bytes(), None));
        }
    }
}
