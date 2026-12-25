use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::UNIX_EPOCH;

use image::{ImageFormat, ImageReader};
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::osu_db::detect_osu_installations;

const MIB: usize = 1024 * 1024;
const MAX_INI_BYTES: usize = 256 * 1024;
const MAX_FILE_BYTES: usize = 16 * MIB;
const MAX_SKIN_BYTES: usize = 64 * MIB;
const MAX_IMAGE_SIDE: u32 = 4096;
const MAX_IMAGE_PIXELS: u64 = 32 * 1024 * 1024;
const MAX_FILES: usize = 256;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSkinSummary {
    pub key: String,
    pub folder_name: String,
    pub name: String,
    pub author: String,
    pub image_count: usize,
    pub sound_count: usize,
    pub has_preview_circle: bool,
    pub has_preview_overlay: bool,
    pub modified_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSkinScanResult {
    pub folder: String,
    pub configured: bool,
    pub auto_detected: bool,
    pub exists: bool,
    pub skins: Vec<LocalSkinSummary>,
}

#[derive(Clone, Debug)]
pub struct ResolvedLocalSkinsFolder {
    pub folder: String,
    pub configured: bool,
    pub auto_detected: bool,
    pub exists: bool,
}

#[derive(Clone, Debug)]
pub struct LocalSkinPreview {
    pub bytes: Vec<u8>,
    pub content_type: &'static str,
}

fn element_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(hitcircle|hitcircleoverlay|approachcircle|sliderstartcircle|sliderstartcircleoverlay|sliderendcircle|sliderendcircleoverlay|reversearrow|sliderfollowcircle|sliderb|sliderb-?0|sliderscorepoint)(@2x)?\.(png|webp|jpe?g)$").unwrap()
    })
}

fn sound_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(?:(?:normal|soft|drum)-(?:hitnormal|hitwhistle|hitfinish|hitclap|slidertick|sliderslide|sliderwhistle)|spinnerspin|spinnerbonus)\.(wav|ogg|mp3)$").unwrap()
    })
}

fn image_ext_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\.(png|webp|jpe?g)$").unwrap())
}

fn anim_hint_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:-\d+|sliderb\d+)(?:@2x)?\.(png|webp|jpe?g)$").unwrap())
}

fn clean_label(input: &str) -> String {
    input
        .chars()
        .filter(|&c| {
            let u = c as u32;
            u >= 0x20 && u != 0x7f
        })
        .collect::<String>()
        .trim()
        .chars()
        .take(120)
        .collect()
}

fn decode_ini_bytes(raw: &[u8]) -> String {
    if raw.len() >= 2 {
        if raw[0] == 0xFF && raw[1] == 0xFE {
            let u16s: Vec<u16> = raw[2..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_le_bytes(*c))
                .collect();
            return String::from_utf16_lossy(&u16s);
        }
        if raw[0] == 0xFE && raw[1] == 0xFF {
            let u16s: Vec<u16> = raw[2..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_be_bytes(*c))
                .collect();
            return String::from_utf16_lossy(&u16s);
        }
    }
    let text = String::from_utf8_lossy(raw);
    text.strip_prefix('\u{FEFF}').unwrap_or(&text).to_string()
}

struct ParsedIniMeta {
    name: String,
    author: String,
    hit_circle_prefix: String,
}

impl Default for ParsedIniMeta {
    fn default() -> Self {
        Self {
            name: String::new(),
            author: String::new(),
            hit_circle_prefix: "default".to_string(),
        }
    }
}

fn normalize_hit_circle_prefix(raw: &str) -> String {
    let replaced = raw.replace('\\', "/");
    let mut parts = Vec::new();
    for seg in replaced.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return String::new();
        }
        if seg.chars().any(|c| (c as u32) < 0x20 || (c as u32) == 0x7f) {
            return String::new();
        }
        parts.push(seg.to_lowercase());
    }
    let joined = parts.join("/");
    if joined.is_empty() || joined.len() > 160 || image_ext_re().is_match(&joined) {
        return String::new();
    }
    joined
}

fn parse_ini_meta(text: &str) -> ParsedIniMeta {
    let mut meta = ParsedIniMeta::default();
    let mut section = String::new();
    let mut values = BTreeMap::<String, String>::new();

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with("//") || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') {
            if let Some(end) = line.find(']') {
                section = line[1..end].trim().to_lowercase();
                continue;
            }
        }
        let Some((k, rest)) = line.split_once(':') else {
            continue;
        };
        if section.is_empty() {
            continue;
        }
        let key = k.trim().to_lowercase();
        let val = rest.split("//").next().unwrap_or("").trim().to_string();
        values.insert(format!("{section}/{key}"), val);
    }

    if let Some(v) = values.get("general/name") {
        meta.name = clean_label(v);
    }
    if let Some(v) = values.get("general/author") {
        meta.author = clean_label(v);
    }
    if let Some(raw_prefix) = values.get("fonts/hitcircleprefix") {
        let norm = normalize_hit_circle_prefix(raw_prefix);
        if !norm.is_empty() {
            meta.hit_circle_prefix = norm;
        }
    }
    meta
}

fn is_symlink_or_reparse(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return true;
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

fn canonical_string_norm(path: &Path) -> Option<String> {
    let canon = fs::canonicalize(path).ok()?;
    let mut s = canon.to_string_lossy().replace('\\', "/");
    if let Some(stripped) = s.strip_prefix("//?/") {
        s = stripped.to_string();
    }
    Some(s)
}

fn is_canonical_inside(root_canon: &str, candidate_canon: &str) -> bool {
    if root_canon.is_empty() || candidate_canon.is_empty() {
        return false;
    }
    let root_l = root_canon.trim_end_matches('/').to_lowercase();
    let cand_l = candidate_canon.to_lowercase();
    cand_l.starts_with(&format!("{root_l}/"))
}

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn is_valid_local_skin_key(key: &str) -> bool {
    if key == "." {
        return true;
    }
    if key.is_empty() || key.len() > 255 || key == ".." {
        return false;
    }
    !key.chars().any(|c| {
        let u = c as u32;
        u < 0x20 || u == 0x7f || c == '/' || c == '\\' || c == ':'
    })
}

fn logical_key_of(rel_lower: &str) -> String {
    let base = match rel_lower.rfind('.') {
        Some(dot) => &rel_lower[..dot],
        None => rel_lower,
    };
    base.strip_suffix("@2x").unwrap_or(base).to_string()
}

fn variant_rank(rel_lower: &str) -> i32 {
    let is_2x = rel_lower.contains("@2x.");
    let ext = rel_lower.rsplit('.').next().unwrap_or("");
    let ext_rank = match ext {
        "png" | "wav" => 0,
        "webp" | "ogg" => 1,
        "jpg" | "mp3" => 2,
        "jpeg" => 3,
        _ => 9,
    };
    (if is_2x { 0 } else { 10 }) + ext_rank
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" | "jpeg" => "image/jpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp3" => "audio/mpeg",
        _ => "application/octet-stream",
    }
}

fn blank_transparent_png_bytes() -> &'static [u8] {
    static BYTES: OnceLock<Vec<u8>> = OnceLock::new();
    BYTES
        .get_or_init(|| {
            let img = image::RgbaImage::from_pixel(1, 1, image::Rgba([0, 0, 0, 0]));
            let mut buf = Cursor::new(Vec::new());
            img.write_to(&mut buf, ImageFormat::Png).unwrap();
            buf.into_inner()
        })
        .as_slice()
}

fn silent_one_ms_wav_bytes() -> &'static [u8] {
    static BYTES: OnceLock<Vec<u8>> = OnceLock::new();
    BYTES
        .get_or_init(|| {
            let sample_rate: u32 = 44100;
            let channels: u16 = 1;
            let bits: u16 = 16;
            let frames: u32 = 44;
            let data_bytes: u32 = frames * (channels as u32) * ((bits / 8) as u32);
            let riff_size: u32 = 36 + data_bytes;
            let byte_rate: u32 = sample_rate * (channels as u32) * ((bits / 8) as u32);
            let block_align: u16 = channels * (bits / 8);

            let mut out = vec![0u8; 44 + data_bytes as usize];
            out[0..4].copy_from_slice(b"RIFF");
            out[4..8].copy_from_slice(&riff_size.to_le_bytes());
            out[8..12].copy_from_slice(b"WAVE");
            out[12..16].copy_from_slice(b"fmt ");
            out[16..20].copy_from_slice(&16u32.to_le_bytes());
            out[20..22].copy_from_slice(&1u16.to_le_bytes());
            out[22..24].copy_from_slice(&channels.to_le_bytes());
            out[24..28].copy_from_slice(&sample_rate.to_le_bytes());
            out[28..32].copy_from_slice(&byte_rate.to_le_bytes());
            out[32..34].copy_from_slice(&block_align.to_le_bytes());
            out[34..36].copy_from_slice(&bits.to_le_bytes());
            out[36..40].copy_from_slice(b"data");
            out[40..44].copy_from_slice(&data_bytes.to_le_bytes());
            out
        })
        .as_slice()
}

fn is_empty_or_zero_frame_wav(bytes: &[u8], ext: &str) -> bool {
    if bytes.is_empty() {
        return true;
    }
    if ext != "wav" || bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return false;
    }
    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        if id == b"data" {
            return chunk_size == 0;
        }
        if chunk_size > bytes.len() - pos - 8 {
            break;
        }
        let step = 8usize
            .saturating_add(chunk_size)
            .saturating_add(chunk_size & 1);
        if step < 8 || pos.saturating_add(step) > bytes.len() {
            break;
        }
        pos += step;
    }
    false
}

fn is_animated_png(bytes: &[u8]) -> bool {
    const SIG: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.len() < 33 || bytes[..8] != SIG {
        return false;
    }
    let mut at = 8usize;
    while at + 12 <= bytes.len() {
        let len =
            u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as usize;
        if len > bytes.len() - at - 12 {
            break;
        }
        if &bytes[at + 4..at + 8] == b"acTL" {
            return true;
        }
        at += len + 12;
    }
    false
}

fn is_animated_webp(bytes: &[u8]) -> bool {
    bytes.len() >= 30
        && &bytes[0..4] == b"RIFF"
        && &bytes[8..12] == b"WEBP"
        && &bytes[12..16] == b"VP8X"
        && (bytes[20] & 0x02) != 0
}

fn digit_regex_for_prefix(prefix_lower: &str) -> Option<Regex> {
    let escaped = regex::escape(prefix_lower);
    Regex::new(&format!(r"^{escaped}-[0-9](@2x)?\.(png|webp|jpe?g)$")).ok()
}

struct DiscoveredFile {
    rel_lower: String,
    abs_path: PathBuf,
    is_image: bool,
    file_size: u64,
}

struct SkinFolderDiscovery {
    folder_display_name: String,
    skin_ini_text: Option<String>,
    meta: ParsedIniMeta,
    supported: Vec<DiscoveredFile>,
    ignored_count: usize,
    has_animations: bool,
    latest_mtime_ms: i64,
}

fn resolve_subdir_case_insensitive(
    skin_dir: &Path,
    skin_canon: &str,
    rel_subdir_lower: &str,
) -> Option<PathBuf> {
    if rel_subdir_lower.is_empty() {
        return Some(skin_dir.to_path_buf());
    }
    let mut current = skin_dir.to_path_buf();
    for seg in rel_subdir_lower.split('/').filter(|s| !s.is_empty()) {
        if seg == "." || seg == ".." || seg.contains(':') {
            return None;
        }
        let mut matched = None;
        let entries = fs::read_dir(&current).ok()?;
        for entry in entries.flatten() {
            let p = entry.path();
            if is_symlink_or_reparse(&p) || !p.is_dir() {
                continue;
            }
            if let Some(name) = entry.file_name().to_str() {
                if name.to_lowercase() == seg {
                    matched = Some(p);
                    break;
                }
            }
        }
        current = matched?;
    }
    let canon = canonical_string_norm(&current)?;
    if !is_canonical_inside(skin_canon, &canon) {
        return None;
    }
    Some(current)
}

fn read_bounded_bytes(path: &Path, limit: usize) -> Option<Vec<u8>> {
    use std::io::Read;
    let file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > limit as u64 {
        return None;
    }
    let mut buf = Vec::with_capacity(meta.len() as usize);
    file.take(limit as u64 + 1).read_to_end(&mut buf).ok()?;
    (buf.len() <= limit).then_some(buf)
}

fn discover_skin_folder(skin_dir: &Path, display_name: &str) -> Option<SkinFolderDiscovery> {
    if !skin_dir.is_dir() {
        return None;
    }
    let skin_canon = canonical_string_norm(skin_dir)?;
    let dir_meta = fs::metadata(skin_dir).ok()?;
    let fallback_name = skin_dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    let mut out = SkinFolderDiscovery {
        folder_display_name: if display_name.is_empty() {
            fallback_name
        } else {
            display_name.to_string()
        },
        skin_ini_text: None,
        meta: ParsedIniMeta::default(),
        supported: Vec::new(),
        ignored_count: 0,
        has_animations: false,
        latest_mtime_ms: mtime_ms(&dir_meta),
    };

    let mut root_files: Vec<(PathBuf, String, fs::Metadata)> = Vec::new();
    if let Ok(rd) = fs::read_dir(skin_dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if is_symlink_or_reparse(&p) {
                continue;
            }
            let Ok(m) = fs::metadata(&p) else { continue };
            if !m.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            root_files.push((p, name, m));
        }
    }

    for (p, name, m) in &root_files {
        if name.eq_ignore_ascii_case("skin.ini") {
            let Some(ini_canon) = canonical_string_norm(p) else {
                continue;
            };
            if !is_canonical_inside(&skin_canon, &ini_canon) {
                continue;
            }
            if (m.len() as usize) <= MAX_INI_BYTES {
                if let Some(raw) = read_bounded_bytes(p, MAX_INI_BYTES) {
                    let text = decode_ini_bytes(&raw);
                    out.meta = parse_ini_meta(&text);
                    out.skin_ini_text = Some(text);
                    out.latest_mtime_ms = out.latest_mtime_ms.max(mtime_ms(m));
                }
            }
            break;
        }
    }

    let digit_re = digit_regex_for_prefix(&out.meta.hit_circle_prefix);
    let digit_subdir = out
        .meta
        .hit_circle_prefix
        .rfind('/')
        .map(|i| out.meta.hit_circle_prefix[..i].to_string())
        .unwrap_or_default();

    let mut seen: HashSet<String> = HashSet::new();
    let mut inspect_entries =
        |entries: &[(PathBuf, String, fs::Metadata)], rel_prefix: &str, root_level: bool| {
            for (p, name, m) in entries {
                let name_lower = name.to_lowercase();
                let rel_lower = if rel_prefix.is_empty() {
                    name_lower.clone()
                } else {
                    format!("{rel_prefix}/{name_lower}")
                };
                if !seen.insert(rel_lower.clone()) {
                    continue;
                }
                if (root_level && name_lower == "skin.ini") || name_lower == ".ds_store" {
                    continue;
                }
                let is_elem = root_level && element_re().is_match(&rel_lower);
                let is_sound = root_level && sound_re().is_match(&rel_lower);
                let is_digit = digit_re.as_ref().is_some_and(|re| re.is_match(&rel_lower));
                if is_elem || is_sound || is_digit {
                    let Some(file_canon) = canonical_string_norm(p) else {
                        continue;
                    };
                    if !is_canonical_inside(&skin_canon, &file_canon) {
                        continue;
                    }
                    out.supported.push(DiscoveredFile {
                        rel_lower,
                        abs_path: p.clone(),
                        is_image: !is_sound,
                        file_size: m.len(),
                    });
                    out.latest_mtime_ms = out.latest_mtime_ms.max(mtime_ms(m));
                } else {
                    out.ignored_count += 1;
                    if anim_hint_re().is_match(&rel_lower) {
                        out.has_animations = true;
                    }
                }
            }
        };

    inspect_entries(&root_files, "", true);

    if !digit_subdir.is_empty() {
        if let Some(sub_path) =
            resolve_subdir_case_insensitive(skin_dir, &skin_canon, &digit_subdir)
        {
            let mut sub_files = Vec::new();
            if let Ok(rd) = fs::read_dir(&sub_path) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if is_symlink_or_reparse(&p) {
                        continue;
                    }
                    let Ok(m) = fs::metadata(&p) else { continue };
                    if m.is_file() {
                        sub_files.push((p, entry.file_name().to_string_lossy().into_owned(), m));
                    }
                }
            }
            inspect_entries(&sub_files, &digit_subdir, false);
        }
    }

    Some(out)
}

fn summarize_skin_folder(
    skin_dir: &Path,
    key: &str,
    display_name: &str,
) -> Option<LocalSkinSummary> {
    let disc = discover_skin_folder(skin_dir, display_name)?;
    if disc.supported.is_empty() {
        return None;
    }

    let mut image_keys = HashSet::new();
    let mut sound_keys = HashSet::new();
    let mut has_circle = false;
    let mut has_overlay = false;

    for f in &disc.supported {
        let lkey = logical_key_of(&f.rel_lower);
        if f.is_image {
            if lkey == "hitcircle" && f.file_size > 0 {
                has_circle = true;
            }
            if lkey == "hitcircleoverlay" && f.file_size > 0 {
                has_overlay = true;
            }
            image_keys.insert(lkey);
        } else {
            sound_keys.insert(lkey);
        }
    }
    if image_keys.is_empty() && sound_keys.is_empty() {
        return None;
    }

    let mut name = if disc.meta.name.is_empty() {
        clean_label(&disc.folder_display_name)
    } else {
        disc.meta.name
    };
    if name.is_empty() {
        name = "自定义皮肤".to_string();
    }

    Some(LocalSkinSummary {
        key: key.to_string(),
        folder_name: disc.folder_display_name,
        name,
        author: disc.meta.author,
        image_count: image_keys.len(),
        sound_count: sound_keys.len(),
        has_preview_circle: has_circle,
        has_preview_overlay: has_overlay,
        modified_ms: disc.latest_mtime_ms,
    })
}

pub fn suggested_local_skins_folder(songs_folder_hint: &str) -> String {
    let mut installs: Vec<PathBuf> = Vec::new();
    let trimmed = songs_folder_hint.trim();
    if !trimmed.is_empty() {
        if let Some(parent) = Path::new(trimmed).parent() {
            installs.push(parent.to_path_buf());
        }
    }
    for dir in detect_osu_installations() {
        if !installs.contains(&dir) {
            installs.push(dir);
        }
    }
    for inst in installs {
        let skins = inst.join("Skins");
        if skins.is_dir() {
            return skins.to_string_lossy().replace('\\', "/");
        }
    }
    String::new()
}

pub fn resolve_local_skins_folder(
    configured_folder: &str,
    songs_folder_hint: &str,
) -> ResolvedLocalSkinsFolder {
    let trimmed = configured_folder.trim();
    if !trimmed.is_empty() {
        let norm = trimmed.replace('\\', "/");
        return ResolvedLocalSkinsFolder {
            exists: Path::new(&norm).is_dir(),
            folder: norm,
            configured: true,
            auto_detected: false,
        };
    }
    let detected = suggested_local_skins_folder(songs_folder_hint);
    if !detected.is_empty() {
        return ResolvedLocalSkinsFolder {
            exists: Path::new(&detected).is_dir(),
            folder: detected,
            configured: false,
            auto_detected: true,
        };
    }
    ResolvedLocalSkinsFolder {
        folder: String::new(),
        configured: false,
        auto_detected: false,
        exists: false,
    }
}

fn find_skin_ini_in_dir(dir: &Path, root_canon: &str) -> bool {
    let Ok(rd) = fs::read_dir(dir) else {
        return false;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        if is_symlink_or_reparse(&p) || !p.is_file() {
            continue;
        }
        if entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case("skin.ini")
        {
            if let Some(canon) = canonical_string_norm(&p) {
                if is_canonical_inside(root_canon, &canon) {
                    return true;
                }
            }
        }
    }
    false
}

pub fn scan_local_skins(configured_folder: &str, songs_folder_hint: &str) -> LocalSkinScanResult {
    let resolved = resolve_local_skins_folder(configured_folder, songs_folder_hint);
    let mut out = LocalSkinScanResult {
        folder: resolved.folder.clone(),
        configured: resolved.configured,
        auto_detected: resolved.auto_detected,
        exists: resolved.exists,
        skins: Vec::new(),
    };
    if !resolved.exists || resolved.folder.is_empty() {
        return out;
    }

    let root_path = Path::new(&resolved.folder);
    let Some(root_canon) = canonical_string_norm(root_path) else {
        return out;
    };
    let root_name = root_path.file_name().and_then(|s| s.to_str()).unwrap_or("");

    if find_skin_ini_in_dir(root_path, &root_canon) {
        if let Some(single) = summarize_skin_folder(root_path, ".", root_name) {
            out.skins.push(single);
        }
        return out;
    }

    if let Ok(rd) = fs::read_dir(root_path) {
        for entry in rd.flatten() {
            let child = entry.path();
            if is_symlink_or_reparse(&child) || !child.is_dir() {
                continue;
            }
            let child_name = entry.file_name().to_string_lossy().into_owned();
            if child_name.eq_ignore_ascii_case("__MACOSX")
                || child_name.eq_ignore_ascii_case(".git")
            {
                continue;
            }
            if !is_valid_local_skin_key(&child_name) {
                continue;
            }
            let Some(child_canon) = canonical_string_norm(&child) else {
                continue;
            };
            if !is_canonical_inside(&root_canon, &child_canon) {
                continue;
            }
            if let Some(summary) = summarize_skin_folder(&child, &child_name, &child_name) {
                out.skins.push(summary);
            }
        }
    }

    if out.skins.is_empty() {
        if let Some(single) = summarize_skin_folder(root_path, ".", root_name) {
            out.skins.push(single);
        }
    }

    out.skins.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| {
                a.folder_name
                    .to_lowercase()
                    .cmp(&b.folder_name.to_lowercase())
            })
    });

    out
}

fn resolve_skin_dir_from_key(root_folder: &str, skin_key: &str) -> Option<PathBuf> {
    if root_folder.is_empty() || !is_valid_local_skin_key(skin_key) {
        return None;
    }
    let root = Path::new(root_folder);
    if !root.is_dir() {
        return None;
    }
    if skin_key == "." {
        return Some(root.to_path_buf());
    }
    let root_canon = canonical_string_norm(root)?;
    let child = root.join(skin_key);
    if !child.is_dir() || is_symlink_or_reparse(&child) {
        return None;
    }
    let child_canon = canonical_string_norm(&child)?;
    if !is_canonical_inside(&root_canon, &child_canon) {
        return None;
    }
    Some(child)
}

pub fn read_local_skin_preview(
    root_folder: &str,
    skin_key: &str,
    asset_name: &str,
) -> Option<LocalSkinPreview> {
    if asset_name != "hitcircle" && asset_name != "hitcircleoverlay" {
        return None;
    }
    let skin_dir = resolve_skin_dir_from_key(root_folder, skin_key)?;
    let skin_canon = canonical_string_norm(&skin_dir)?;

    let mut candidates = Vec::new();
    let rd = fs::read_dir(&skin_dir).ok()?;
    for entry in rd.flatten() {
        let p = entry.path();
        if is_symlink_or_reparse(&p) || !p.is_file() {
            continue;
        }
        let lower = entry.file_name().to_string_lossy().to_lowercase();
        if !element_re().is_match(&lower) || logical_key_of(&lower) != asset_name {
            continue;
        }
        let Some(canon) = canonical_string_norm(&p) else {
            continue;
        };
        if !is_canonical_inside(&skin_canon, &canon) {
            continue;
        }
        let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(u64::MAX);
        candidates.push((lower, p, size));
    }
    if candidates.is_empty() {
        return None;
    }
    candidates.sort_by_key(|(lower, _, _)| variant_rank(lower));

    for (_, path, size) in candidates {
        if (size as usize) > MAX_FILE_BYTES {
            continue;
        }
        if size == 0 {
            return Some(LocalSkinPreview {
                bytes: blank_transparent_png_bytes().to_vec(),
                content_type: "image/png",
            });
        }
        let Some(raw) = read_bounded_bytes(&path, MAX_FILE_BYTES) else {
            continue;
        };
        let Ok(reader) = ImageReader::new(Cursor::new(&raw)).with_guessed_format() else {
            continue;
        };
        let Some(fmt) = reader.format() else {
            continue;
        };
        let Ok((w, h)) = reader.into_dimensions() else {
            continue;
        };
        if w == 0 || h == 0 || w > MAX_IMAGE_SIDE || h > MAX_IMAGE_SIDE {
            continue;
        }
        match fmt {
            ImageFormat::Png if !is_animated_png(&raw) => {
                return Some(LocalSkinPreview {
                    bytes: raw,
                    content_type: "image/png",
                });
            }
            ImageFormat::WebP if !is_animated_webp(&raw) => {
                return Some(LocalSkinPreview {
                    bytes: raw,
                    content_type: "image/webp",
                });
            }
            ImageFormat::Jpeg => {
                return Some(LocalSkinPreview {
                    bytes: raw,
                    content_type: "image/jpeg",
                });
            }
            ImageFormat::Bmp => {
                if let Ok(img) = image::load_from_memory_with_format(&raw, ImageFormat::Bmp) {
                    let mut out = Cursor::new(Vec::new());
                    if img.write_to(&mut out, ImageFormat::Png).is_ok() {
                        return Some(LocalSkinPreview {
                            bytes: out.into_inner(),
                            content_type: "image/png",
                        });
                    }
                }
            }
            _ => continue,
        }
    }
    None
}

/// Pack a local osu! skin folder into the exact binary frame format expected by `desktopLocalSkins.ts`:
/// [4-byte big-endian JSON header length][compact UTF-8 JSON header][concatenated file payloads].
pub fn pack_local_skin_bundle(root_folder: &str, skin_key: &str) -> Result<Vec<u8>, String> {
    let skin_dir = resolve_skin_dir_from_key(root_folder, skin_key)
        .ok_or_else(|| "未找到指定的本地皮肤目录".to_string())?;
    let dir_name = skin_dir.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let disc = discover_skin_folder(&skin_dir, dir_name)
        .ok_or_else(|| "无法读取皮肤文件夹".to_string())?;
    if disc.supported.is_empty() {
        return Err("皮肤文件夹中没有可用的 osu!standard 物件图片、数字或游戏音效".to_string());
    }

    let mut name = if disc.meta.name.is_empty() {
        clean_label(&disc.folder_display_name)
    } else {
        disc.meta.name
    };
    if name.is_empty() {
        name = "自定义皮肤".to_string();
    }

    let mut groups: BTreeMap<String, Vec<DiscoveredFile>> = BTreeMap::new();
    for f in disc.supported {
        groups
            .entry(logical_key_of(&f.rel_lower))
            .or_default()
            .push(f);
    }

    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut total_bytes: usize = 0;
    let mut total_pixels: u64 = 0;

    'groups: for (_, mut variants) in groups {
        variants.sort_by(|a, b| {
            variant_rank(&a.rel_lower)
                .cmp(&variant_rank(&b.rel_lower))
                .then_with(|| a.rel_lower.cmp(&b.rel_lower))
        });

        for v in variants {
            if files.len() >= MAX_FILES {
                warnings.push("可用皮肤资源超过 256 个，多余文件已忽略".to_string());
                break 'groups;
            }
            if (v.file_size as usize) > MAX_FILE_BYTES {
                warnings.push(format!("「{}」超过单文件 16 MiB 限制，已跳过", v.rel_lower));
                continue;
            }
            let Some(raw) = read_bounded_bytes(&v.abs_path, MAX_FILE_BYTES) else {
                warnings.push(format!(
                    "「{}」无法读取或超过单文件 16 MiB 限制，已跳过",
                    v.rel_lower
                ));
                continue;
            };
            let ext = v.rel_lower.rsplit('.').next().unwrap_or("");
            let stem = v
                .rel_lower
                .rfind('.')
                .map(|i| &v.rel_lower[..i])
                .unwrap_or(&v.rel_lower);

            if !v.is_image {
                let (stored_path, stored_bytes) = if is_empty_or_zero_frame_wav(&raw, ext) {
                    (format!("{stem}.wav"), silent_one_ms_wav_bytes().to_vec())
                } else {
                    (v.rel_lower.clone(), raw)
                };
                if stored_bytes.len() > MAX_FILE_BYTES
                    || total_bytes + stored_bytes.len() > MAX_SKIN_BYTES
                {
                    warnings.push(format!("「{}」超出总容量 64 MiB 限制，已跳过", v.rel_lower));
                    continue;
                }
                total_bytes += stored_bytes.len();
                files.insert(stored_path, stored_bytes);
                break;
            }

            let (stored_path, stored_bytes, pixels) = if raw.is_empty()
                && (ext == "png" || ext == "webp")
            {
                (
                    format!("{stem}.png"),
                    blank_transparent_png_bytes().to_vec(),
                    1u64,
                )
            } else {
                let Ok(reader) = ImageReader::new(Cursor::new(&raw)).with_guessed_format() else {
                    warnings.push(format!(
                        "「{}」图片格式或尺寸不符合限制，已跳过",
                        v.rel_lower
                    ));
                    continue;
                };
                let Some(fmt) = reader.format() else {
                    warnings.push(format!("「{}」图片格式不受支持，已跳过", v.rel_lower));
                    continue;
                };
                let Ok((w, h)) = reader.into_dimensions() else {
                    warnings.push(format!(
                        "「{}」图片格式或尺寸不符合限制，已跳过",
                        v.rel_lower
                    ));
                    continue;
                };
                if w == 0 || h == 0 || w > MAX_IMAGE_SIDE || h > MAX_IMAGE_SIDE {
                    warnings.push(format!(
                        "「{}」图片格式或尺寸不符合限制，已跳过",
                        v.rel_lower
                    ));
                    continue;
                }
                if (fmt == ImageFormat::Png && is_animated_png(&raw))
                    || (fmt == ImageFormat::WebP && is_animated_webp(&raw))
                {
                    warnings.push(format!(
                        "「{}」是动画图片，仅支持静态图片，已跳过",
                        v.rel_lower
                    ));
                    continue;
                }
                let px = (w as u64) * (h as u64);
                if total_pixels + px > MAX_IMAGE_PIXELS {
                    warnings.push(format!("「{}」超出 3200 万总像素限制，已跳过", v.rel_lower));
                    continue;
                }
                match fmt {
                    ImageFormat::Png => (format!("{stem}.png"), raw, px),
                    ImageFormat::WebP => (format!("{stem}.webp"), raw, px),
                    ImageFormat::Jpeg => {
                        let out_ext = if ext == "jpeg" { "jpeg" } else { "jpg" };
                        (format!("{stem}.{out_ext}"), raw, px)
                    }
                    ImageFormat::Bmp => {
                        let Ok(img) = image::load_from_memory_with_format(&raw, ImageFormat::Bmp)
                        else {
                            warnings.push(format!("「{}」无法解码，已跳过", v.rel_lower));
                            continue;
                        };
                        let mut enc = Cursor::new(Vec::new());
                        if img.write_to(&mut enc, ImageFormat::Png).is_err() {
                            warnings.push(format!("「{}」无法转换格式，已跳过", v.rel_lower));
                            continue;
                        }
                        (format!("{stem}.png"), enc.into_inner(), px)
                    }
                    _ => {
                        warnings.push(format!("「{}」图片格式不受支持，已跳过", v.rel_lower));
                        continue;
                    }
                }
            };

            if stored_bytes.is_empty()
                || stored_bytes.len() > MAX_FILE_BYTES
                || total_bytes + stored_bytes.len() > MAX_SKIN_BYTES
            {
                warnings.push(format!("「{}」超出总容量 64 MiB 限制，已跳过", v.rel_lower));
                continue;
            }
            total_bytes += stored_bytes.len();
            total_pixels += pixels;
            files.insert(stored_path, stored_bytes);
            break;
        }
    }

    if files.is_empty() {
        return Err("皮肤文件夹中没有可以正常读取的物件图片、数字或游戏音效".to_string());
    }

    let total_payload: usize = files.values().map(|v| v.len()).sum();
    let mut payload = Vec::with_capacity(total_payload);
    let mut files_meta = Vec::with_capacity(files.len());
    for (path, data) in files {
        let offset = payload.len();
        let size = data.len();
        let ext = path.rsplit('.').next().unwrap_or("");
        let mime = mime_for_ext(ext);
        payload.extend_from_slice(&data);
        files_meta.push(serde_json::json!({
            "path": path,
            "mime": mime,
            "offset": offset,
            "size": size,
        }));
    }

    let header_obj = serde_json::json!({
        "key": skin_key,
        "folderName": disc.folder_display_name,
        "name": name,
        "author": disc.meta.author,
        "skinIni": disc.skin_ini_text,
        "warnings": warnings,
        "ignoredCount": disc.ignored_count,
        "hasAnimations": disc.has_animations,
        "files": files_meta,
    });
    let header_json =
        serde_json::to_vec(&header_obj).map_err(|e| format!("打包皮肤头失败：{e}"))?;
    let header_len = u32::try_from(header_json.len()).map_err(|_| "皮肤头过大".to_string())?;

    let mut frame = Vec::with_capacity(4 + header_json.len() + payload.len());
    frame.extend_from_slice(&header_len.to_be_bytes());
    frame.extend_from_slice(&header_json);
    frame.extend_from_slice(&payload);
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_and_packs_local_skin_with_zero_byte_normalization() {
        let tmp = tempfile::tempdir().unwrap();
        let skin_dir = tmp.path().join("MyTestSkin");
        fs::create_dir_all(&skin_dir).unwrap();
        fs::write(
            skin_dir.join("skin.ini"),
            "[General]\nName: Neon Pink\nAuthor: Tester\n",
        )
        .unwrap();
        // 0-byte png -> normalized to 1x1 transparent PNG
        fs::write(skin_dir.join("hitcircle.png"), b"").unwrap();
        // 0-byte wav -> normalized to 1ms silent WAV
        fs::write(skin_dir.join("normal-hitnormal.wav"), b"").unwrap();

        let root = tmp.path().to_string_lossy().to_string();
        let scan = scan_local_skins(&root, "");
        assert!(scan.exists);
        assert_eq!(scan.skins.len(), 1);
        assert_eq!(scan.skins[0].name, "Neon Pink");
        assert_eq!(scan.skins[0].author, "Tester");
        assert_eq!(scan.skins[0].image_count, 1);
        assert_eq!(scan.skins[0].sound_count, 1);

        let bundle = pack_local_skin_bundle(&root, "MyTestSkin").unwrap();
        assert!(bundle.len() > 4);
        let hlen = u32::from_be_bytes([bundle[0], bundle[1], bundle[2], bundle[3]]) as usize;
        let header: serde_json::Value = serde_json::from_slice(&bundle[4..4 + hlen]).unwrap();
        assert_eq!(header["name"], "Neon Pink");
        let files = header["files"].as_array().unwrap();
        assert_eq!(files.len(), 2);
        for f in files {
            assert!(f["size"].as_u64().unwrap() > 0);
        }
    }

    #[test]
    fn rejects_invalid_skin_keys() {
        assert!(is_valid_local_skin_key("."));
        assert!(is_valid_local_skin_key("My Skin 1.0"));
        assert!(!is_valid_local_skin_key(""));
        assert!(!is_valid_local_skin_key(".."));
        assert!(!is_valid_local_skin_key("../escape"));
        assert!(!is_valid_local_skin_key("a\\b"));
        assert!(!is_valid_local_skin_key("C:bad"));
    }
}
