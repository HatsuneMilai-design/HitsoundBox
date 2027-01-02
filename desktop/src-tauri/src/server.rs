use std::collections::HashMap;
use std::fs;
use std::io::SeekFrom;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::{Body, Bytes};
use axum::extract::{Request, State};
use axum::http::header::{self, HeaderName, HeaderValue};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::Router;
use percent_encoding::percent_decode_str;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio::sync::{Notify, Semaphore};

use crate::auth::{AuthManager, ProxySession};
use crate::files::{
    canonical_songs_prefix, resolve_local_beatmap_media, resolve_local_beatmap_media_with_prefix,
};
use crate::local_sound_cache::LocalSoundCache;
use crate::skins::{
    is_valid_local_skin_key, pack_local_skin_bundle, read_local_skin_preview,
    resolve_local_skins_folder, scan_local_skins,
};
use crate::user_sound_download::{BYPASS_LOCAL_SOUND_HEADER, EXPECTED_SESSION_HEADER};

pub const DEFAULT_PREFERRED_PORT: u16 = 18473;
const MAX_REQUEST_BODY_BYTES: usize = 256 * 1024 * 1024;
const MAX_PROXY_RESPONSE_BYTES: usize = 256 * 1024 * 1024;
// The cloud permits 300 MiB of sound files, plus cover art and ZIP metadata.
const MAX_LIBRARY_ZIP_BYTES: u64 = 320 * 1024 * 1024;
const MAX_DISK_SERVE_BYTES: usize = 128 * 1024 * 1024;
const LOCAL_IMPORT_TTL_MS: u64 = 120_000;
const LOCAL_IMPORT_MAX_ENTRIES: usize = 16;
const LOCAL_IMPORT_MAX_TOTAL_BYTES: usize = 1536 * 1024 * 1024;
const MAX_THUMB_SOURCE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_THUMB_FALLBACK_BYTES: u64 = 8 * 1024 * 1024;
const THUMB_NEG_TTL_MS: u64 = 60_000;
const THUMB_NEG_MAX_ENTRIES: usize = 512;
const THUMB_MEM_MAX_ENTRIES: usize = 256;
const THUMB_MEM_MAX_BYTES: usize = 16 * 1024 * 1024;
const THUMB_DISK_MAX_FILES: usize = 2000;
const THUMB_DISK_MAX_BYTES: u64 = 128 * 1024 * 1024;
const THUMB_DECODE_CONCURRENCY: usize = 4;

static THUMB_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn atomic_replace_thumb(src: &Path, dst: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING};
        let src_w: Vec<u16> = src
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let dst_w: Vec<u16> = dst
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let ok = unsafe { MoveFileExW(src_w.as_ptr(), dst_w.as_ptr(), MOVEFILE_REPLACE_EXISTING) };
        if ok != 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }
    #[cfg(not(windows))]
    {
        fs::rename(src, dst)
    }
}

fn prune_thumb_cache_dir(cache_dir: &Path) {
    let Ok(rd) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;
    for entry in rd.flatten() {
        let p = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let len = meta.len();
        total_bytes = total_bytes.saturating_add(len);
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        files.push((p, len, mtime));
    }
    if files.len() <= THUMB_DISK_MAX_FILES && total_bytes <= THUMB_DISK_MAX_BYTES {
        return;
    }
    files.sort_by_key(|(_, _, t)| *t);
    let mut count = files.len();
    for (p, len, _) in files {
        if count <= THUMB_DISK_MAX_FILES && total_bytes <= THUMB_DISK_MAX_BYTES {
            break;
        }
        if fs::remove_file(&p).is_ok() {
            count = count.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(len);
        }
    }
}

struct ThumbMemoryCache {
    entries: HashMap<String, (Vec<u8>, u64)>,
    total_bytes: usize,
    tick: u64,
}

impl ThumbMemoryCache {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            total_bytes: 0,
            tick: 0,
        }
    }

    fn get(&mut self, key: &str) -> Option<Vec<u8>> {
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        let entry = self.entries.get_mut(key)?;
        entry.1 = tick;
        Some(entry.0.clone())
    }

    fn put(&mut self, key: String, bytes: Vec<u8>) {
        let len = bytes.len();
        if len > THUMB_MEM_MAX_BYTES / 2 {
            return;
        }
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        if let Some((old, _)) = self.entries.insert(key, (bytes, tick)) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
        }
        self.total_bytes = self.total_bytes.saturating_add(len);

        while self.entries.len() > THUMB_MEM_MAX_ENTRIES || self.total_bytes > THUMB_MEM_MAX_BYTES {
            let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, (_, t))| *t)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some((removed, _)) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.len());
            }
        }
    }
}

struct ThumbnailCache {
    dir: PathBuf,
    thumb_mem: Mutex<ThumbMemoryCache>,
    thumb_sem: Arc<Semaphore>,
    thumb_in_flight: Mutex<HashMap<String, Arc<Notify>>>,
    thumb_neg: Mutex<HashMap<String, u64>>,
}

struct ThumbnailFlight {
    cache: Arc<ThumbnailCache>,
    key: String,
}

impl Drop for ThumbnailFlight {
    fn drop(&mut self) {
        let notify = self
            .cache
            .thumb_in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.key);
        if let Some(notify) = notify {
            notify.notify_waiters();
        }
    }
}

impl ThumbnailCache {
    fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            thumb_mem: Mutex::new(ThumbMemoryCache::new()),
            thumb_sem: Arc::new(Semaphore::new(THUMB_DECODE_CONCURRENCY)),
            thumb_in_flight: Mutex::new(HashMap::new()),
            thumb_neg: Mutex::new(HashMap::new()),
        }
    }

    fn record_failure(&self, key: String) {
        let now = now_ms();
        let mut failures = self.thumb_neg.lock().unwrap_or_else(|e| e.into_inner());
        if failures.len() >= THUMB_NEG_MAX_ENTRIES {
            failures.retain(|_, expires| *expires > now);
            if failures.len() >= THUMB_NEG_MAX_ENTRIES {
                if let Some(oldest) = failures
                    .iter()
                    .min_by_key(|(_, expires)| **expires)
                    .map(|(k, _)| k.clone())
                {
                    failures.remove(&oldest);
                }
            }
        }
        failures.insert(key, now.saturating_add(THUMB_NEG_TTL_MS));
    }

    async fn get_or_render(
        self: &Arc<Self>,
        key: &str,
        render: impl FnOnce() -> Option<Vec<u8>> + Send + 'static,
    ) -> Option<Vec<u8>> {
        let flight = loop {
            let wait = {
                let mut flights = self
                    .thumb_in_flight
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if let Some(notify) = flights.get(key) {
                    Arc::clone(notify).notified_owned()
                } else {
                    if let Some(bytes) = self
                        .thumb_mem
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(key)
                    {
                        return Some(bytes);
                    }
                    if self
                        .thumb_neg
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(key)
                        .is_some_and(|expiry| *expiry > now_ms())
                    {
                        return None;
                    }
                    flights.insert(key.to_owned(), Arc::new(Notify::new()));
                    break ThumbnailFlight {
                        cache: Arc::clone(self),
                        key: key.to_owned(),
                    };
                }
            };
            wait.await;
        };

        let dst = self.dir.join(format!("{key}.jpg"));
        if let Ok(bytes) = tokio::fs::read(&dst).await {
            if !bytes.is_empty() {
                self.thumb_mem
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .put(key.to_owned(), bytes.clone());
                return Some(bytes);
            }
        }
        let permit = self.thumb_sem.clone().acquire_owned().await.ok()?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let cache = &flight.cache;
            let key = &flight.key;
            let Some(bytes) = render() else {
                cache.record_failure(key.clone());
                return None;
            };
            let _ = fs::create_dir_all(&cache.dir);
            let seq = THUMB_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp = cache
                .dir
                .join(format!("{key}.tmp.{}.{seq}", std::process::id()));
            if fs::write(&tmp, &bytes).is_ok() && atomic_replace_thumb(&tmp, &dst).is_err() {
                let _ = fs::remove_file(&tmp);
            }
            if seq.is_multiple_of(200) {
                prune_thumb_cache_dir(&cache.dir);
            }
            cache
                .thumb_mem
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .put(key.clone(), bytes.clone());
            Some(bytes)
        })
        .await
        .ok()
        .flatten()
    }
}

fn is_thumb_image_path(path: &Path) -> bool {
    let lower = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(lower.as_str(), "jpg" | "jpeg" | "png" | "webp" | "bmp")
}

fn snap_thumb_width(raw: u32) -> u32 {
    if raw <= 320 {
        256
    } else if raw <= 768 {
        640
    } else {
        1024
    }
}

fn thumb_cache_key(path: &Path, len: u64, mtime_ms: i64, width: u32) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    hasher.update(b"\0");
    hasher.update(len.to_le_bytes());
    hasher.update(mtime_ms.to_le_bytes());
    hasher.update(width.to_le_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(32);
    for b in &digest[..16] {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn render_thumbnail_jpeg(path: &Path, bucket_w: u32) -> Option<Vec<u8>> {
    let reader = image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    let mut reader = reader;
    reader.limits(limits);

    let img = reader.decode().ok()?;
    let resized = if img.width() > bucket_w || img.height() > bucket_w * 2 {
        img.resize(
            bucket_w,
            bucket_w * 2,
            image::imageops::FilterType::Triangle,
        )
    } else {
        img
    };

    let rgb = if resized.color().has_alpha() {
        let rgba = resized.to_rgba8();
        let (rw, rh) = rgba.dimensions();
        let mut out = image::RgbImage::new(rw, rh);
        for (x, y, px) in rgba.enumerate_pixels() {
            let a = px[3] as u32;
            let inv = 255 - a;
            let r = ((px[0] as u32 * a + 34 * inv + 127) / 255) as u8;
            let g = ((px[1] as u32 * a + 34 * inv + 127) / 255) as u8;
            let b = ((px[2] as u32 * a + 43 * inv + 127) / 255) as u8;
            out.put_pixel(x, y, image::Rgb([r, g, b]));
        }
        out
    } else {
        resized.to_rgb8()
    };

    let mut jpeg_buf = Vec::with_capacity(16 * 1024);
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_buf, 82);
    enc.encode(
        rgb.as_raw(),
        rgb.width(),
        rgb.height(),
        image::ExtendedColorType::Rgb8,
    )
    .ok()?;
    Some(jpeg_buf)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn random_hex_token(byte_len: usize) -> String {
    let mut buf = vec![0u8; byte_len];
    getrandom::getrandom(&mut buf).expect("OS CSPRNG unavailable");
    let mut out = String::with_capacity(byte_len * 2);
    for b in buf {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

#[derive(Clone)]
struct LocalImportEntry {
    bytes: Bytes,
    content_type: String,
    expires_ms: u64,
}

pub type AssetLookupFn = Arc<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

pub struct LocalServerState {
    pub port: u16,
    pub used_preferred_port: bool,
    pub session_token: String,
    bootstrap_token: Mutex<Option<String>>,
    pub resources_root: PathBuf,
    pub midi_timbres_root: PathBuf,
    pub auth: Arc<AuthManager>,
    pub local_skins_folder: RwLock<String>,
    // Publish the configured path and its canonical media prefix together.
    songs: RwLock<(String, Option<String>)>,
    saved_songs: RwLock<(String, Option<String>)>,
    thumbnails: Arc<ThumbnailCache>,
    local_imports: Mutex<HashMap<String, LocalImportEntry>>,
    pub local_sound_cache: Arc<LocalSoundCache>,
    asset_lookup: AssetLookupFn,
    document_lookup: RwLock<Option<AssetLookupFn>>,
    on_auth_changed: Arc<dyn Fn() + Send + Sync>,
    auth_refresh_in_flight: AtomicBool,
}

impl LocalServerState {
    pub fn set_document_lookup(&self, lookup: AssetLookupFn) {
        if let Ok(mut guard) = self.document_lookup.write() {
            *guard = Some(lookup);
        }
    }

    async fn lookup_asset(&self, path: &str) -> Option<(Vec<u8>, String)> {
        let lookup = self.asset_lookup.clone();
        let path = path.to_owned();
        tokio::task::spawn_blocking(move || lookup(&path))
            .await
            .ok()
            .flatten()
    }

    async fn lookup_document_index(
        &self,
        is_document_navigation: bool,
    ) -> Option<(Vec<u8>, String)> {
        if is_document_navigation {
            let doc_lookup = self.document_lookup.read().ok().and_then(|g| g.clone());
            if let Some(lookup) = doc_lookup {
                return tokio::task::spawn_blocking(move || lookup("index.html"))
                    .await
                    .ok()
                    .flatten();
            }
        }
        self.lookup_asset("index.html").await
    }

    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn bootstrap_url(&self, next_route: &str) -> String {
        let token = self
            .bootstrap_token
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_default();
        let next = if next_route.starts_with('/') {
            next_route
        } else {
            "/"
        };
        let encoded_next =
            percent_encoding::utf8_percent_encode(next, percent_encoding::NON_ALPHANUMERIC);
        format!(
            "http://127.0.0.1:{}/__desktop/bootstrap?token={token}&next={encoded_next}",
            self.port
        )
    }

    pub fn register_local_import(&self, bytes: Vec<u8>, content_type: &str) -> String {
        let now = now_ms();
        let token = random_hex_token(24);
        if let Ok(mut map) = self.local_imports.lock() {
            map.retain(|_, v| v.expires_ms > now);
            let incoming_len = bytes.len();
            while map.len() >= LOCAL_IMPORT_MAX_ENTRIES
                || map
                    .values()
                    .map(|e| e.bytes.len())
                    .sum::<usize>()
                    .saturating_add(incoming_len)
                    > LOCAL_IMPORT_MAX_TOTAL_BYTES
            {
                let Some(oldest_key) = map
                    .iter()
                    .min_by_key(|(_, e)| e.expires_ms)
                    .map(|(k, _)| k.clone())
                else {
                    break;
                };
                map.remove(&oldest_key);
            }
            map.insert(
                token.clone(),
                LocalImportEntry {
                    bytes: Bytes::from(bytes),
                    content_type: if content_type.is_empty() {
                        "application/octet-stream".to_string()
                    } else {
                        content_type.to_string()
                    },
                    expires_ms: now + LOCAL_IMPORT_TTL_MS,
                },
            );
        }
        format!("/__desktop/local-import/{token}")
    }

    pub fn set_songs_folder(&self, songs: &str) {
        let trimmed = songs.trim().to_string();
        let prefix = canonical_songs_prefix(&trimmed);
        *self.songs.write().unwrap_or_else(|e| e.into_inner()) = (trimmed, prefix);
    }

    pub fn set_saved_songs_folder(&self, saved: &str) {
        let trimmed = saved.trim().to_string();
        let prefix = canonical_songs_prefix(&trimmed);
        *self.saved_songs.write().unwrap_or_else(|e| e.into_inner()) = (trimmed, prefix);
    }

    pub fn set_skins_folder(&self, skins: &str) {
        if let Ok(mut g) = self.local_skins_folder.write() {
            *g = skins.trim().to_string();
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn start_local_server(
    preferred_port: u16,
    resources_root: PathBuf,
    midi_timbres_root: PathBuf,
    thumb_cache_dir: PathBuf,
    auth: Arc<AuthManager>,
    initial_songs: String,
    initial_saved_songs: String,
    initial_skins: String,
    local_sound_cache: Arc<LocalSoundCache>,
    asset_lookup: AssetLookupFn,
    on_auth_changed: Arc<dyn Fn() + Send + Sync>,
) -> Result<Arc<LocalServerState>, String> {
    // The port is part of the WebView's persistent storage origin.
    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], preferred_port)))
        .await
        .map_err(|e| {
            format!("无法使用本地端口 {preferred_port}。请关闭占用端口的程序后重试。({e})")
        })?;

    let port = listener
        .local_addr()
        .map_err(|e| format!("获取本地服务端口失败：{e}"))?
        .port();

    let initial_prefix = canonical_songs_prefix(&initial_songs);
    let initial_saved_prefix = canonical_songs_prefix(&initial_saved_songs);
    let state = Arc::new(LocalServerState {
        port,
        used_preferred_port: true,
        session_token: random_hex_token(32),
        bootstrap_token: Mutex::new(Some(random_hex_token(32))),
        resources_root,
        midi_timbres_root,
        auth,
        local_skins_folder: RwLock::new(initial_skins),
        songs: RwLock::new((initial_songs, initial_prefix)),
        saved_songs: RwLock::new((initial_saved_songs, initial_saved_prefix)),
        thumbnails: Arc::new(ThumbnailCache::new(thumb_cache_dir)),
        local_imports: Mutex::new(HashMap::new()),
        local_sound_cache,
        asset_lookup,
        document_lookup: RwLock::new(None),
        on_auth_changed,
        auth_refresh_in_flight: AtomicBool::new(false),
    });

    let thumb_dir_bg = state.thumbnails.dir.clone();
    tokio::task::spawn_blocking(move || prune_thumb_cache_dir(&thumb_dir_bg));

    let weak = Arc::downgrade(&state);
    tokio::spawn(async move {
        let interval = if cfg!(test) {
            Duration::from_millis(25)
        } else {
            Duration::from_secs(30)
        };
        loop {
            tokio::time::sleep(interval).await;
            let Some(server) = weak.upgrade() else { break };
            // Skip busy ticks. Requests also discard stale entries.
            if let Ok(mut imports) = server.local_imports.try_lock() {
                let now = now_ms();
                imports.retain(|_, entry| entry.expires_ms > now);
            };
        }
    });

    let app = Router::new()
        .fallback(any(dispatch_request))
        .with_state(state.clone());

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(state)
}

pub fn mime_type_for_path(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".webmanifest") {
        "application/manifest+json; charset=utf-8"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else if lower.ends_with(".ttf") {
        "font/ttf"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else if lower.ends_with(".wav") {
        "audio/wav"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else if lower.ends_with(".ogg") {
        "audio/ogg"
    } else if lower.ends_with(".flac") {
        "audio/flac"
    } else if lower.ends_with(".txt") || lower.ends_with(".osu") {
        "text/plain; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

fn has_suspicious_path_segments(raw_path: &str) -> bool {
    if raw_path.contains('\\') || raw_path.contains('\0') {
        return true;
    }
    let decoded = percent_decode_str(raw_path).decode_utf8_lossy();
    if decoded.contains('\\') || decoded.contains('\0') {
        return true;
    }
    decoded.split('/').any(|seg| seg == "." || seg == "..")
}

fn safe_resolve_under(root: &Path, encoded_rel: &str) -> Option<PathBuf> {
    let root_canon = fs::canonicalize(root).ok()?;
    let rel_raw = percent_decode_str(encoded_rel).decode_utf8_lossy();
    let rel = rel_raw.trim_start_matches('/');
    if rel.is_empty() || rel.contains('\\') || rel.contains(':') {
        return None;
    }
    if rel.chars().any(|c| (c as u32) < 0x20 || (c as u32) == 0x7f) {
        return None;
    }
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
    }
    let cand = root_canon.join(rel);
    if !cand.is_file() {
        return None;
    }
    let cand_canon = fs::canonicalize(&cand).ok()?;
    let r_str = root_canon
        .to_string_lossy()
        .replace('\\', "/")
        .to_lowercase();
    let c_str = cand_canon
        .to_string_lossy()
        .replace('\\', "/")
        .to_lowercase();
    let prefix = format!("{}/", r_str.trim_end_matches('/'));
    if !c_str.starts_with(&prefix) {
        return None;
    }
    Some(cand_canon)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn cookie_has_exact_value(cookie_header: &str, name: &str, expected: &str) -> bool {
    if cookie_header.is_empty() || name.is_empty() || expected.is_empty() {
        return false;
    }
    for part in cookie_header.split(';') {
        if let Some((k, v)) = part.trim().split_once('=') {
            if k.trim() == name && constant_time_eq(v.trim().as_bytes(), expected.as_bytes()) {
                return true;
            }
        }
    }
    false
}

fn is_authorized_host(state: &LocalServerState, headers: &axum::http::HeaderMap) -> bool {
    let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let h = host.trim().to_ascii_lowercase();
    let expected = format!("127.0.0.1:{}", state.port);
    #[cfg(debug_assertions)]
    if h == "127.0.0.1:1420" || h == "localhost:1420" || h == format!("localhost:{}", state.port) {
        return true;
    }
    h == expected
}

fn is_authorized_proxy_request(
    state: &LocalServerState,
    method: &Method,
    headers: &axum::http::HeaderMap,
) -> bool {
    if !is_authorized_host(state, headers) {
        return false;
    }
    #[cfg(debug_assertions)]
    {
        let _ = method;
        // During Vite dev (`tauri dev` on 127.0.0.1:1420), Vite proxies /api and /__desktop here.
        if let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
            let h = host.trim().to_ascii_lowercase();
            if h == "127.0.0.1:1420" || h == "localhost:1420" {
                return true;
            }
        }
    }
    let cookie = headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !cookie_has_exact_value(cookie, "hsb_local_token", &state.session_token) {
        return false;
    }
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    if let Some(origin) = origin {
        if !origin.trim().eq_ignore_ascii_case(&state.origin()) {
            return false;
        }
    } else if cfg!(not(debug_assertions))
        && !matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS)
    {
        return false;
    }
    if let Some(site) = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
        let s = site.trim().to_ascii_lowercase();
        if !s.is_empty() && s != "same-origin" && s != "none" {
            return false;
        }
    }
    true
}

fn rewrite_matching_origin_url(raw: &str, from_origin: &url::Url, to_origin_str: &str) -> String {
    if let Ok(parsed) = url::Url::parse(raw) {
        if parsed.origin() == from_origin.origin() {
            let mut rebuilt = String::from(to_origin_str);
            rebuilt.push_str(parsed.path());
            if let Some(q) = parsed.query() {
                rebuilt.push('?');
                rebuilt.push_str(q);
            }
            if let Some(f) = parsed.fragment() {
                rebuilt.push('#');
                rebuilt.push_str(f);
            }
            return rebuilt;
        }
    }
    raw.to_string()
}

fn is_proxy_prefix(path: &str) -> bool {
    path == "/api"
        || path.starts_with("/api/")
        || path.starts_with("/community/")
        || path.starts_with("/sounds/")
        || path.starts_with("/sounds-extra/")
}

fn is_blocked_forward_x_header(key_lower: &str) -> bool {
    key_lower.starts_with("x-forwarded-")
        || key_lower == "x-real-ip"
        || key_lower == "x-client-ip"
        || key_lower.starts_with("x-original-")
        || key_lower.starts_with("x-rewrite-")
        || key_lower.starts_with("cf-")
        || key_lower == EXPECTED_SESSION_HEADER
        || key_lower == BYPASS_LOCAL_SOUND_HEADER
}

fn parse_query_params(raw_query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in raw_query.split('&').filter(|s| !s.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let dk = percent_decode_str(k).decode_utf8_lossy().into_owned();
        let dv = percent_decode_str(v).decode_utf8_lossy().into_owned();
        map.insert(dk, dv);
    }
    map
}

fn parse_byte_range(range_hdr: &str, total_size: usize) -> Option<(usize, usize)> {
    if total_size == 0 {
        return None;
    }
    let spec = range_hdr.trim().strip_prefix("bytes=")?.trim();
    if spec.contains(',') {
        return None;
    }
    let (left, right) = spec.split_once('-')?;
    let left = left.trim();
    let right = right.trim();
    if left.is_empty() {
        let suffix: usize = right.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_size.saturating_sub(suffix);
        return Some((start, total_size - 1));
    }
    let start: usize = left.parse().ok()?;
    if start >= total_size {
        return None;
    }
    if right.is_empty() {
        return Some((start, total_size - 1));
    }
    let end: usize = right.parse().ok()?;
    if end < start {
        return None;
    }
    Some((start, end.min(total_size - 1)))
}

fn build_response(
    method: &Method,
    status: StatusCode,
    content_type: &str,
    body: Vec<u8>,
    extra_headers: &[(&str, String)],
) -> Response {
    let len = body.len();
    let body = if *method == Method::HEAD
        || status == StatusCode::NO_CONTENT
        || status == StatusCode::NOT_MODIFIED
    {
        Body::empty()
    } else {
        Body::from(body)
    };
    sized_response(status, content_type, len, body, extra_headers)
}

fn serve_bytes_with_range(
    method: &Method,
    content_type: &str,
    bytes: impl Into<Bytes>,
    req_headers: &axum::http::HeaderMap,
    mut extra_headers: Vec<(&str, String)>,
) -> Response {
    let bytes = bytes.into();
    extra_headers.push(("Accept-Ranges", "bytes".to_string()));
    let (status, bytes) = if let Some(range) = req_headers.get(header::RANGE) {
        let Some((start, end)) = range
            .to_str()
            .ok()
            .and_then(|s| parse_byte_range(s, bytes.len()))
        else {
            extra_headers.push(("Content-Range", format!("bytes */{}", bytes.len())));
            return sized_response(
                StatusCode::RANGE_NOT_SATISFIABLE,
                content_type,
                0,
                Body::empty(),
                &extra_headers,
            );
        };
        extra_headers.push((
            "Content-Range",
            format!("bytes {start}-{end}/{}", bytes.len()),
        ));
        (StatusCode::PARTIAL_CONTENT, bytes.slice(start..=end))
    } else {
        (StatusCode::OK, bytes)
    };
    let len = bytes.len();
    let body = if *method == Method::HEAD {
        Body::empty()
    } else {
        Body::from(bytes)
    };
    sized_response(status, content_type, len, body, &extra_headers)
}

fn sized_response(
    status: StatusCode,
    content_type: &str,
    content_len: usize,
    body: Body,
    extra_headers: &[(&str, String)],
) -> Response {
    let mut builder = Response::builder()
        .status(status)
        .header("X-Content-Type-Options", "nosniff")
        .header("X-Frame-Options", "DENY")
        .header("Referrer-Policy", "same-origin");
    if !content_type.is_empty() {
        builder = builder.header(header::CONTENT_TYPE, content_type);
    }
    for (k, v) in extra_headers {
        if let (Ok(hn), Ok(hv)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            builder = builder.header(hn, hv);
        }
    }
    builder
        .header(header::CONTENT_LENGTH, content_len)
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

enum DiskFileMode {
    Standard,
    Sandboxed,
    ThumbnailFallback,
}

async fn serve_disk_file(
    method: &Method,
    file_path: &Path,
    req_headers: &axum::http::HeaderMap,
    cache_control: &str,
    mode: DiskFileMode,
) -> Response {
    let Ok(file) = tokio::fs::File::open(file_path).await else {
        return build_response(
            method,
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            b"Not found".to_vec(),
            &[],
        );
    };
    serve_open_disk_file(
        method,
        file_path,
        req_headers,
        cache_control,
        mode,
        &[],
        file,
    )
    .await
}

async fn serve_open_disk_file(
    method: &Method,
    file_path: &Path,
    req_headers: &axum::http::HeaderMap,
    cache_control: &str,
    mode: DiskFileMode,
    extra_headers: &[(&str, String)],
    mut file: tokio::fs::File,
) -> Response {
    let Ok(meta) = file.metadata().await else {
        return build_response(
            method,
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            b"Not found".to_vec(),
            &[],
        );
    };
    if matches!(mode, DiskFileMode::ThumbnailFallback) && meta.len() > MAX_THUMB_FALLBACK_BYTES {
        return build_response(
            method,
            StatusCode::PAYLOAD_TOO_LARGE,
            "text/plain; charset=utf-8",
            Vec::new(),
            &[("Cache-Control", "private, max-age=60".to_string())],
        );
    }
    let total_len = usize::try_from(meta.len()).unwrap_or(usize::MAX);
    let mime = mime_type_for_path(&file_path.to_string_lossy());
    let mut extra = Vec::with_capacity(3 + extra_headers.len());
    if !cache_control.is_empty() {
        extra.push(("Cache-Control", cache_control.to_string()));
    }
    if !matches!(mode, DiskFileMode::Standard) {
        extra.push((
            "Content-Security-Policy",
            "sandbox; default-src 'none'".to_string(),
        ));
    }
    extra.push(("Accept-Ranges", "bytes".to_string()));
    for (k, v) in extra_headers {
        extra.push((k, v.clone()));
    }

    let (status, start, len) = if let Some(range) = req_headers.get(header::RANGE) {
        let parsed = range
            .to_str()
            .ok()
            .and_then(|s| parse_byte_range(s, total_len));
        let Some((start, end)) = parsed else {
            extra.push(("Content-Range", format!("bytes */{total_len}")));
            return sized_response(
                StatusCode::RANGE_NOT_SATISFIABLE,
                mime,
                0,
                Body::empty(),
                &extra,
            );
        };
        extra.push(("Content-Range", format!("bytes {start}-{end}/{total_len}")));
        (StatusCode::PARTIAL_CONTENT, start, end - start + 1)
    } else {
        (StatusCode::OK, 0, total_len)
    };
    if *method == Method::HEAD {
        return sized_response(status, mime, len, Body::empty(), &extra);
    }
    if len > MAX_DISK_SERVE_BYTES {
        return build_response(
            method,
            StatusCode::PAYLOAD_TOO_LARGE,
            "text/plain; charset=utf-8",
            b"File too large".to_vec(),
            &[],
        );
    }
    if start != 0 && file.seek(SeekFrom::Start(start as u64)).await.is_err() {
        return build_response(
            method,
            StatusCode::INTERNAL_SERVER_ERROR,
            "text/plain; charset=utf-8",
            b"Read error".to_vec(),
            &[],
        );
    }
    let stream = tokio_util::io::ReaderStream::new(file.take(len as u64));
    sized_response(status, mime, len, Body::from_stream(stream), &extra)
}

async fn dispatch_request(State(state): State<Arc<LocalServerState>>, req: Request) -> Response {
    let method = req.method().clone();
    let uri = req.uri().clone();
    let headers = req.headers().clone();
    let path = uri.path().to_string();
    let raw_query = uri.query().unwrap_or("").to_string();
    let target = if raw_query.is_empty() {
        path.clone()
    } else {
        format!("{path}?{raw_query}")
    };

    if !is_authorized_host(&state, &headers) {
        return build_response(
            &method,
            StatusCode::FORBIDDEN,
            "text/plain; charset=utf-8",
            b"Invalid host".to_vec(),
            &[],
        );
    }

    if !path.starts_with('/') || has_suspicious_path_segments(&path) {
        return build_response(
            &method,
            StatusCode::BAD_REQUEST,
            "text/plain; charset=utf-8",
            b"Invalid path".to_vec(),
            &[],
        );
    }

    // 0. Single-use bootstrap handshake to issue HttpOnly SameSite=Strict hsb_local_token cookie.
    if path == "/__desktop/bootstrap" {
        if method != Method::GET {
            return build_response(
                &method,
                StatusCode::METHOD_NOT_ALLOWED,
                "text/plain; charset=utf-8",
                b"Method not allowed".to_vec(),
                &[],
            );
        }
        let query = parse_query_params(&raw_query);
        let supplied = query.get("token").map(|s| s.as_str()).unwrap_or("");
        let valid = {
            let mut guard = state
                .bootstrap_token
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match guard.as_deref() {
                Some(expected)
                    if !expected.is_empty()
                        && constant_time_eq(expected.as_bytes(), supplied.as_bytes()) =>
                {
                    *guard = None; // consume single-use token
                    true
                }
                _ => false,
            }
        };
        if !valid {
            return build_response(
                &method,
                StatusCode::FORBIDDEN,
                "text/plain; charset=utf-8",
                b"Invalid bootstrap token".to_vec(),
                &[("Cache-Control", "no-store".to_string())],
            );
        }
        let next = query
            .get("next")
            .filter(|n| {
                n.starts_with('/') && !n.starts_with("//") && !has_suspicious_path_segments(n)
            })
            .map(|s| s.as_str())
            .unwrap_or("/");
        let boot_nonce = random_hex_token(8);
        let next_location = if next.contains('?') {
            format!("{next}&_hsb_boot={boot_nonce}")
        } else {
            format!("{next}?_hsb_boot={boot_nonce}")
        };
        let signed_in = state.auth.snapshot().signed_in;
        let signed_in_cookie = if signed_in {
            "osl_signed_in=1; Path=/; SameSite=Lax".to_string()
        } else {
            "osl_signed_in=; Max-Age=0; Path=/; SameSite=Lax".to_string()
        };
        let token_cookie = format!(
            "hsb_local_token={}; Path=/; HttpOnly; SameSite=Strict",
            state.session_token
        );
        return Response::builder()
            .status(StatusCode::FOUND)
            .header(header::LOCATION, next_location)
            .header(header::CACHE_CONTROL, "no-store, no-cache, must-revalidate")
            .header("Clear-Site-Data", "\"cache\"")
            .header(header::SET_COOKIE, token_cookie)
            .header(header::SET_COOKIE, signed_in_cookie)
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    // 1. One-time local file import endpoint (/ __desktop/local-import/<token>)
    if let Some(token) = path.strip_prefix("/__desktop/local-import/") {
        if !is_authorized_proxy_request(&state, &method, &headers) {
            return build_response(
                &method,
                StatusCode::FORBIDDEN,
                "application/json; charset=utf-8",
                br#"{"error":"forbidden"}"#.to_vec(),
                &[],
            );
        }
        if method != Method::GET && method != Method::HEAD {
            return build_response(
                &method,
                StatusCode::METHOD_NOT_ALLOWED,
                "text/plain; charset=utf-8",
                b"Method not allowed".to_vec(),
                &[],
            );
        }
        let now = now_ms();
        let has_range = headers.contains_key(header::RANGE);
        let entry = {
            let mut map = state
                .local_imports
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.retain(|_, v| v.expires_ms > now);
            if method == Method::GET && !has_range {
                map.remove(token)
            } else {
                map.get(token).cloned()
            }
        };
        let Some(entry) = entry else {
            return build_response(
                &method,
                StatusCode::NOT_FOUND,
                "application/json; charset=utf-8",
                br#"{"error":"expired"}"#.to_vec(),
                &[("Cache-Control", "no-store".to_string())],
            );
        };
        return serve_bytes_with_range(
            &method,
            &entry.content_type,
            entry.bytes,
            &headers,
            vec![("Cache-Control", "no-store".to_string())],
        );
    }

    // 1b. Local osu! skins endpoints (/__desktop/local-skins/*)
    if path.starts_with("/__desktop/local-skins/") {
        if !is_authorized_proxy_request(&state, &method, &headers) {
            return build_response(
                &method,
                StatusCode::FORBIDDEN,
                "application/json; charset=utf-8",
                br#"{"error":"forbidden"}"#.to_vec(),
                &[],
            );
        }
        if method != Method::GET && method != Method::HEAD {
            return build_response(
                &method,
                StatusCode::METHOD_NOT_ALLOWED,
                "text/plain; charset=utf-8",
                b"Method not allowed".to_vec(),
                &[],
            );
        }
        let query = parse_query_params(&raw_query);
        let skins_folder = state
            .local_skins_folder
            .read()
            .map(|g| g.clone())
            .unwrap_or_default();
        let songs_folder = state.songs.read().map(|g| g.0.clone()).unwrap_or_default();

        if path == "/__desktop/local-skins/list" {
            let scan =
                tokio::task::spawn_blocking(move || scan_local_skins(&skins_folder, &songs_folder))
                    .await
                    .unwrap_or_else(|_| crate::skins::LocalSkinScanResult {
                        folder: String::new(),
                        configured: false,
                        auto_detected: false,
                        exists: false,
                        skins: Vec::new(),
                    });
            let bytes = serde_json::to_vec(&scan).unwrap_or_else(|_| b"{}".to_vec());
            return build_response(
                &method,
                StatusCode::OK,
                "application/json; charset=utf-8",
                bytes,
                &[("Cache-Control", "no-store".to_string())],
            );
        }

        if path == "/__desktop/local-skins/preview" {
            let skin_key = query.get("skin").cloned().unwrap_or_default();
            let asset = query.get("asset").cloned().unwrap_or_default();
            if !is_valid_local_skin_key(&skin_key)
                || (asset != "hitcircle" && asset != "hitcircleoverlay")
            {
                return build_response(
                    &method,
                    StatusCode::BAD_REQUEST,
                    "application/json; charset=utf-8",
                    br#"{"error":"invalid parameters"}"#.to_vec(),
                    &[("Cache-Control", "no-store".to_string())],
                );
            }
            let preview = tokio::task::spawn_blocking(move || {
                let resolved = resolve_local_skins_folder(&skins_folder, &songs_folder);
                if !resolved.exists {
                    return None;
                }
                read_local_skin_preview(&resolved.folder, &skin_key, &asset)
            })
            .await
            .ok()
            .flatten();
            return match preview {
                Some(p) => build_response(
                    &method,
                    StatusCode::OK,
                    p.content_type,
                    p.bytes,
                    &[("Cache-Control", "no-cache".to_string())],
                ),
                None => build_response(
                    &method,
                    StatusCode::NOT_FOUND,
                    "text/plain; charset=utf-8",
                    b"Not found".to_vec(),
                    &[("Cache-Control", "no-store".to_string())],
                ),
            };
        }

        if path == "/__desktop/local-skins/bundle" {
            let skin_key = query.get("skin").cloned().unwrap_or_default();
            if !is_valid_local_skin_key(&skin_key) {
                return build_response(
                    &method,
                    StatusCode::BAD_REQUEST,
                    "application/json; charset=utf-8",
                    "{\"error\":\"无效的本地皮肤路径\"}".as_bytes().to_vec(),
                    &[("Cache-Control", "no-store".to_string())],
                );
            }
            let packed = tokio::task::spawn_blocking(move || {
                let resolved = resolve_local_skins_folder(&skins_folder, &songs_folder);
                if !resolved.exists {
                    return Err((
                        StatusCode::NOT_FOUND,
                        "未找到本地皮肤目录，请重新选择皮肤文件夹".to_string(),
                    ));
                }
                pack_local_skin_bundle(&resolved.folder, &skin_key)
                    .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e))
            })
            .await
            .unwrap_or_else(|_| {
                Err((StatusCode::INTERNAL_SERVER_ERROR, "打包本地皮肤失败".into()))
            });
            return match packed {
                Ok(bytes) => serve_bytes_with_range(
                    &method,
                    "application/octet-stream",
                    bytes,
                    &headers,
                    vec![("Cache-Control", "no-store".to_string())],
                ),
                Err((status, msg)) => {
                    let body = serde_json::to_vec(&serde_json::json!({ "error": msg }))
                        .unwrap_or_default();
                    build_response(
                        &method,
                        status,
                        "application/json; charset=utf-8",
                        body,
                        &[("Cache-Control", "no-store".to_string())],
                    )
                }
            };
        }

        return build_response(
            &method,
            StatusCode::NOT_FOUND,
            "application/json; charset=utf-8",
            br#"{"error":"unknown local skins route"}"#.to_vec(),
            &[("Cache-Control", "no-store".to_string())],
        );
    }

    // 1c. Local beatmap media preview (cover image & audio preview strictly confined inside Songs folder)
    if path == "/__desktop/local-beatmap-media" {
        if !is_authorized_proxy_request(&state, &method, &headers) {
            return build_response(
                &method,
                StatusCode::FORBIDDEN,
                "application/json; charset=utf-8",
                br#"{"error":"forbidden"}"#.to_vec(),
                &[],
            );
        }
        if method != Method::GET && method != Method::HEAD {
            return build_response(
                &method,
                StatusCode::METHOD_NOT_ALLOWED,
                "text/plain; charset=utf-8",
                b"Method not allowed".to_vec(),
                &[],
            );
        }
        let query = parse_query_params(&raw_query);
        let req_path = query.get("path").cloned().unwrap_or_default();
        let req_width = query
            .get("w")
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&w| w > 0);
        let (songs_folder, cached_prefix) = state
            .songs
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let (saved_folder, saved_prefix) = state
            .saved_songs
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();

        let resolved = tokio::task::spawn_blocking(move || {
            let from_songs = match cached_prefix {
                Some(prefix) => resolve_local_beatmap_media_with_prefix(&prefix, &req_path),
                None => resolve_local_beatmap_media(&songs_folder, &req_path),
            };
            if from_songs.is_some() {
                return from_songs;
            }
            if saved_folder.is_empty() {
                return None;
            }
            match saved_prefix {
                Some(prefix) => resolve_local_beatmap_media_with_prefix(&prefix, &req_path),
                None => resolve_local_beatmap_media(&saved_folder, &req_path),
            }
        })
        .await
        .ok()
        .flatten();

        let Some(resolved) = resolved else {
            return build_response(
                &method,
                StatusCode::NOT_FOUND,
                "text/plain; charset=utf-8",
                b"Media not found".to_vec(),
                &[("Cache-Control", "no-store".to_string())],
            );
        };

        if let Some(raw_w) = req_width {
            if (method == Method::GET || method == Method::HEAD) && is_thumb_image_path(&resolved) {
                let bucket_w = snap_thumb_width(raw_w);
                if let Ok(meta) = tokio::fs::metadata(&resolved).await {
                    let len = meta.len();
                    if len > 0 && len <= MAX_THUMB_SOURCE_BYTES {
                        let mtime_ms = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as i64)
                            .unwrap_or(0);
                        let key = thumb_cache_key(&resolved, len, mtime_ms, bucket_w);

                        let src = resolved.clone();
                        if let Some(bytes) = state
                            .thumbnails
                            .get_or_render(&key, move || render_thumbnail_jpeg(&src, bucket_w))
                            .await
                        {
                            return build_response(
                                &method,
                                StatusCode::OK,
                                "image/jpeg",
                                bytes,
                                &[("Cache-Control", "private, max-age=3600".to_string())],
                            );
                        }
                    }
                }
                return serve_disk_file(
                    &method,
                    &resolved,
                    &headers,
                    "private, max-age=600",
                    DiskFileMode::ThumbnailFallback,
                )
                .await;
            }
        }

        return serve_disk_file(
            &method,
            &resolved,
            &headers,
            "private, max-age=600",
            DiskFileMode::Sandboxed,
        )
        .await;
    }

    // 2. Bundled offline official hitsounds (/samples/official/v2/*)
    if let Some(rel) = path.strip_prefix("/samples/official/v2/") {
        if method != Method::GET && method != Method::HEAD {
            return build_response(
                &method,
                StatusCode::METHOD_NOT_ALLOWED,
                "text/plain; charset=utf-8",
                b"Method not allowed".to_vec(),
                &[],
            );
        }
        if let Some(resolved) = safe_resolve_under(&state.resources_root.join("official"), rel) {
            return serve_disk_file(
                &method,
                &resolved,
                &headers,
                "public, max-age=3600",
                DiskFileMode::Standard,
            )
            .await;
        }
        return build_response(
            &method,
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            b"Official sample not found".to_vec(),
            &[],
        );
    }

    // 3. Drum / instrument catalogs & bundled files; missing large audio falls through to upstream proxy
    if path.starts_with("/samples/drums/") || path.starts_with("/samples/instruments/") {
        if method != Method::GET && method != Method::HEAD {
            return build_response(
                &method,
                StatusCode::METHOD_NOT_ALLOWED,
                "text/plain; charset=utf-8",
                b"Method not allowed".to_vec(),
                &[],
            );
        }
        let rel = &path["/samples/".len()..];
        if let Some(resolved) = safe_resolve_under(&state.resources_root.join("samples"), rel) {
            return serve_disk_file(
                &method,
                &resolved,
                &headers,
                "public, max-age=3600",
                DiskFileMode::Standard,
            )
            .await;
        }
        if !is_authorized_proxy_request(&state, &method, &headers) {
            return build_response(
                &method,
                StatusCode::FORBIDDEN,
                "application/json; charset=utf-8",
                br#"{"error":"forbidden"}"#.to_vec(),
                &[],
            );
        }
        let session = state.auth.proxy_session();
        return proxy_upstream(&state, session, method, &target, &headers, Vec::new()).await;
    }

    // 3b. Installed MIDI timbre packs (<install_dir>/MidiTimbres/<id>/*)
    if let Some(rel) = path.strip_prefix("/local-midi-timbres/") {
        if method != Method::GET && method != Method::HEAD {
            return build_response(
                &method,
                StatusCode::METHOD_NOT_ALLOWED,
                "text/plain; charset=utf-8",
                b"Method not allowed".to_vec(),
                &[],
            );
        }
        if let Some(resolved) = safe_resolve_under(&state.midi_timbres_root, rel) {
            return serve_disk_file(
                &method,
                &resolved,
                &headers,
                "no-store",
                DiskFileMode::Standard,
            )
            .await;
        }
        return build_response(
            &method,
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            b"MIDI timbre file not found".to_vec(),
            &[],
        );
    }

    // 4. Upstream API and community audio proxy routes (local Hitsound/ cache intercepts first)
    if is_proxy_prefix(&path) {
        if !is_authorized_proxy_request(&state, &method, &headers) {
            return build_response(
                &method,
                StatusCode::FORBIDDEN,
                "application/json; charset=utf-8",
                br#"{"error":"forbidden"}"#.to_vec(),
                &[],
            );
        }
        // Bind the identity before waiting for either the disk cache or the request body.
        let session = state.auth.proxy_session();
        if headers.get(EXPECTED_SESSION_HEADER).is_some_and(|v| {
            v.to_str().ok().and_then(|s| s.parse::<u64>().ok()) != Some(session.generation)
        }) {
            return session_changed(&method);
        }
        let bypass_local = headers
            .get(BYPASS_LOCAL_SOUND_HEADER)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.trim() == "1");
        let is_local_sound_candidate = (method == Method::GET || method == Method::HEAD)
            && !bypass_local
            && (path.starts_with("/community/")
                || path.starts_with("/sounds/")
                || path.starts_with("/sounds-extra/"));
        if is_local_sound_candidate {
            let cache = Arc::clone(&state.local_sound_cache);
            let req_path = path.clone();
            let uid = session.user_id;
            let disk_path =
                tokio::task::spawn_blocking(move || cache.resolve_open_file(&req_path, uid))
                    .await
                    .ok()
                    .flatten();
            if let Some((disk_path, file)) = disk_path {
                let response = serve_open_disk_file(
                    &method,
                    &disk_path,
                    &headers,
                    "no-store",
                    DiskFileMode::Sandboxed,
                    &[("X-HSB-Local-Hit", "1".to_string())],
                    tokio::fs::File::from_std(file),
                )
                .await;
                return guard_response(&state.auth, session.generation, &method, response);
            }
        }
        let body_bytes = match axum::body::to_bytes(req.into_body(), MAX_REQUEST_BODY_BYTES).await {
            Ok(b) => b.to_vec(),
            Err(_) => {
                return build_response(
                    &method,
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "application/json; charset=utf-8",
                    br#"{"error":"payload too large"}"#.to_vec(),
                    &[],
                );
            }
        };
        return proxy_upstream(&state, session, method, &target, &headers, body_bytes).await;
    }

    if method != Method::GET && method != Method::HEAD {
        return build_response(
            &method,
            StatusCode::METHOD_NOT_ALLOWED,
            "text/plain; charset=utf-8",
            b"Method not allowed".to_vec(),
            &[],
        );
    }

    // 5. Embedded SPA static assets (from Tauri AssetResolver in production)
    // Tauri's AssetResolver::get() falls back to index.html (text/html) for SPA routes and
    // missing files. Never serve HTML from this static-asset branch so SPA routes always reach
    // Step 6 (no-store + CSP + signed-in cookie) and missing asset paths return 404.
    if path != "/" {
        let trimmed = path.trim_start_matches('/');
        let is_html_path = trimmed.eq_ignore_ascii_case("index.html")
            || trimmed.to_ascii_lowercase().ends_with(".html");
        if !is_html_path {
            if let Some((bytes, mime)) = state.lookup_asset(trimmed).await {
                let is_html_mime = mime
                    .split(';')
                    .next()
                    .map(|m| m.trim().eq_ignore_ascii_case("text/html"))
                    .unwrap_or(false);
                if !is_html_mime {
                    let cc = if path.starts_with("/assets/") {
                        "public, max-age=31536000, immutable"
                    } else {
                        "no-cache"
                    };
                    return serve_bytes_with_range(
                        &method,
                        &mime,
                        bytes,
                        &headers,
                        vec![("Cache-Control", cc.to_string())],
                    );
                }
            }
        }
        if path.starts_with("/assets/")
            || path.starts_with("/fonts/")
            || path.starts_with("/icons/")
            || path.starts_with("/samples/")
            || path.ends_with(".js")
            || path.ends_with(".css")
            || path.ends_with(".wasm")
            || path.ends_with(".map")
        {
            return build_response(
                &method,
                StatusCode::NOT_FOUND,
                "text/plain; charset=utf-8",
                b"Asset not found".to_vec(),
                &[("Cache-Control", "no-store".to_string())],
            );
        }
    }

    // 6. SPA index.html fallback with signed-in hint cookie & live-collab-compatible CSP
    let is_document_navigation = method == Method::GET
        && headers
            .get("sec-fetch-dest")
            .and_then(|v| v.to_str().ok())
            .map(|v| v.eq_ignore_ascii_case("document"))
            .unwrap_or(true);
    let Some((index_bytes, _)) = state.lookup_document_index(is_document_navigation).await else {
        return build_response(
            &method,
            StatusCode::SERVICE_UNAVAILABLE,
            "text/plain; charset=utf-8",
            b"Frontend bundle is missing.".to_vec(),
            &[("Cache-Control", "no-store".to_string())],
        );
    };
    let signed_in = state.auth.snapshot().signed_in;
    let signed_in_cookie = if signed_in {
        "osl_signed_in=1; Path=/; SameSite=Lax".to_string()
    } else {
        "osl_signed_in=; Max-Age=0; Path=/; SameSite=Lax".to_string()
    };
    let api_host = state.auth.origin().origin().ascii_serialization();
    let ws_host = api_host
        .replacen("https://", "wss://", 1)
        .replacen("http://", "ws://", 1);
    let local_port = state.port;
    #[cfg(debug_assertions)]
    let local_connect = format!(
        "http://127.0.0.1:{local_port} ws://127.0.0.1:{local_port} http://127.0.0.1:1420 ws://127.0.0.1:1420"
    );
    #[cfg(not(debug_assertions))]
    let local_connect = format!("http://127.0.0.1:{local_port} ws://127.0.0.1:{local_port}");
    // script-src 必须同时包含 'wasm-unsafe-eval' 与 blob:：
    // 编辑器变速不变调（signalsmith-stretch）通过 blob: URL 加载 AudioWorklet 并编译内嵌 WASM，
    // 缺任一项会导致静默回退到 playbackRate 变调（与网页端 securityHeaders.ts 对齐）。
    let csp = format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://a.ppy.sh https://assets.ppy.sh {api_host}; media-src 'self' data: blob: https://b.ppy.sh {api_host}; font-src 'self' data:; connect-src 'self' blob: {api_host} {ws_host} https://a.ppy.sh https://assets.ppy.sh https://b.ppy.sh https://*.sayobot.cn https://*.sayobot.cn:25225 https://osu.direct https://*.osu.direct https://live.hitsoundbox.com wss://live.hitsoundbox.com http://ipc.localhost {local_connect}; worker-src 'self' blob:; object-src 'none'; frame-src 'self' https://player.bilibili.com https://www.youtube-nocookie.com; base-uri 'self'; frame-ancestors 'none'"
    );
    build_response(
        &method,
        StatusCode::OK,
        "text/html; charset=utf-8",
        index_bytes,
        &[
            (
                "Cache-Control",
                "no-store, no-cache, must-revalidate".to_string(),
            ),
            ("Pragma", "no-cache".to_string()),
            ("Set-Cookie", signed_in_cookie),
            ("Content-Security-Policy", csp),
        ],
    )
}

fn trigger_auth_refresh(state: &Arc<LocalServerState>, epoch: u64) {
    let session = state.auth.proxy_session();
    if session.generation != epoch {
        return;
    }
    if state
        .auth_refresh_in_flight
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    struct ResetFlag<'a>(&'a AtomicBool);
    impl Drop for ResetFlag<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }
    let state_bg = Arc::clone(state);
    tokio::spawn(async move {
        let _reset = ResetFlag(&state_bg.auth_refresh_in_flight);
        let _ = state_bg.auth.refresh_for_session(session).await;
        (state_bg.on_auth_changed)();
    });
}

fn is_library_zip_path(path: &str) -> bool {
    path.strip_prefix("/api/libraries/")
        .and_then(|p| p.strip_suffix("/download.zip"))
        .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
}

fn is_review_osz_path(path: &str) -> bool {
    fn id(value: &str) -> bool {
        !value.is_empty()
            && value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    }
    let Some(route) = path.strip_suffix("/osz") else {
        return false;
    };
    if let Some(rest) = route.strip_prefix("/api/events/posts/") {
        return rest
            .split_once("/review/submissions/")
            .is_some_and(|(post, submission)| id(post) && id(submission));
    }
    [
        "/api/mod-queues/submissions/",
        "/api/events/newcomer/submissions/",
    ]
    .iter()
    .any(|prefix| route.strip_prefix(prefix).is_some_and(id))
}

fn stream_archive(
    resp: reqwest::Response,
    method: &Method,
    status: StatusCode,
    headers: &[(String, String)],
    content_type: &str,
    limit: u64,
) -> Response {
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header("X-Content-Type-Options", "nosniff")
        .header("X-Frame-Options", "DENY")
        .header("Referrer-Policy", "same-origin");
    for (key, value) in headers {
        builder = builder.header(key.as_str(), value.as_str());
    }
    // A HEAD body is empty even when the upstream did not advertise an archive length.
    let length = if *method == Method::HEAD {
        resp.headers()
            .get(header::CONTENT_LENGTH)
            .and_then(|h| h.to_str().ok()?.parse::<u64>().ok())
    } else {
        resp.content_length()
    };
    if let Some(len) = length {
        if len > limit {
            return build_response(
                method,
                StatusCode::BAD_GATEWAY,
                "text/plain; charset=utf-8",
                "云端 ZIP 超过下载上限".as_bytes().to_vec(),
                &[("Cache-Control", "no-store".into())],
            );
        }
        builder = builder.header(header::CONTENT_LENGTH, len);
    }
    let body = if *method == Method::HEAD {
        Body::empty()
    } else {
        let stream =
            futures_util::stream::try_unfold((resp, 0u64), move |(mut resp, count)| async move {
                let Some(chunk) = tokio::time::timeout(Duration::from_secs(90), resp.chunk())
                    .await
                    .map_err(std::io::Error::other)?
                    .map_err(std::io::Error::other)?
                else {
                    return Ok(None);
                };
                let next = count.saturating_add(chunk.len() as u64);
                if next > limit {
                    return Err(std::io::Error::other("云端 ZIP 超过下载上限"));
                }
                Ok(Some((chunk, (resp, next))))
            });
        Body::from_stream(stream)
    };
    builder
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn session_changed(method: &Method) -> Response {
    build_response(
        method,
        StatusCode::UNAUTHORIZED,
        "application/json; charset=utf-8",
        r#"{"error":"账号状态已变更"}"#.as_bytes().to_vec(),
        &[("Cache-Control", "no-store".into())],
    )
}

// The response may be polled long after headers are built (including disk audio, ZIP and SSE).
// A chunk already delivered to the transport cannot be recalled.
struct DeferredAuthRefresh {
    state: Arc<LocalServerState>,
    epoch: u64,
    notify_changed: bool,
}

impl Drop for DeferredAuthRefresh {
    fn drop(&mut self) {
        if self.notify_changed && self.state.auth.generation() == self.epoch {
            (self.state.on_auth_changed)();
        }
        trigger_auth_refresh(&self.state, self.epoch);
    }
}

fn guard_response(
    auth: &Arc<AuthManager>,
    epoch: u64,
    method: &Method,
    response: Response,
) -> Response {
    guard_response_with_refresh(auth, epoch, method, response, None)
}

fn guard_response_with_refresh(
    auth: &Arc<AuthManager>,
    epoch: u64,
    method: &Method,
    response: Response,
    deferred_refresh: Option<DeferredAuthRefresh>,
) -> Response {
    use futures_util::StreamExt;
    if auth.generation() != epoch {
        return session_changed(method);
    }
    let (parts, body) = response.into_parts();
    let auth = Arc::clone(auth);
    let inner = body.into_data_stream();
    let stream = futures_util::stream::unfold(
        (inner, auth, deferred_refresh),
        move |(mut inner, auth, mut deferred_refresh)| async move {
            match inner.next().await {
                Some(chunk) => {
                    let item = if auth.generation() != epoch {
                        Err(std::io::Error::other("账号状态已变更"))
                    } else {
                        chunk.map_err(std::io::Error::other)
                    };
                    Some((item, (inner, auth, deferred_refresh)))
                }
                None => {
                    drop(deferred_refresh.take());
                    None
                }
            }
        },
    );
    Response::from_parts(parts, Body::from_stream(stream))
}

async fn proxy_upstream(
    state: &Arc<LocalServerState>,
    session: ProxySession,
    method: Method,
    target: &str,
    headers: &axum::http::HeaderMap,
    body: Vec<u8>,
) -> Response {
    let upstream_origin = state.auth.origin();
    let Ok(upstream_url) = upstream_origin.join(target) else {
        return build_response(
            &method,
            StatusCode::FORBIDDEN,
            "application/json; charset=utf-8",
            "{\"error\":\"无效的转发目标\"}".as_bytes().to_vec(),
            &[],
        );
    };

    if upstream_url.origin() != upstream_origin.origin()
        || !(is_proxy_prefix(upstream_url.path())
            || upstream_url.path().starts_with("/samples/drums/")
            || upstream_url.path().starts_with("/samples/instruments/"))
    {
        return build_response(
            &method,
            StatusCode::FORBIDDEN,
            "application/json; charset=utf-8",
            "{\"error\":\"拒绝向其他站点转发请求\"}".as_bytes().to_vec(),
            &[],
        );
    }

    let zip_download = (method == Method::GET || method == Method::HEAD)
        && is_library_zip_path(upstream_url.path());
    let attachment = (method == Method::GET || method == Method::HEAD)
        && is_review_osz_path(upstream_url.path());
    let req_method =
        reqwest::Method::from_bytes(method.as_str().as_bytes()).unwrap_or(reqwest::Method::GET);
    let offline = || {
        build_response(
            &method,
            StatusCode::SERVICE_UNAVAILABLE,
            "application/json; charset=utf-8",
            "{\"error\":\"当前处于离线状态，无法连接云端服务\"}"
                .as_bytes()
                .to_vec(),
            &[("Cache-Control", "no-store".to_string())],
        )
    };
    let client = match state.auth.http_client().resolve() {
        Ok(client) => client,
        Err(_) => return offline(),
    };
    let mut builder = client
        .request(req_method, upstream_url.clone())
        .timeout(Duration::from_secs(if zip_download || attachment {
            1800
        } else {
            90
        }))
        .header(
            reqwest::header::USER_AGENT,
            concat!(
                "HitsoundBox/",
                env!("CARGO_PKG_VERSION"),
                " (Windows; tauri)"
            ),
        );

    let up_origin_str = upstream_origin.origin().ascii_serialization();
    let local_origin_str = state.origin();
    let local_origin_url = url::Url::parse(&local_origin_str).ok();

    if headers.contains_key(header::ORIGIN)
        || !matches!(method, Method::GET | Method::HEAD | Method::OPTIONS)
    {
        builder = builder.header(reqwest::header::ORIGIN, &up_origin_str);
    }
    if let Some(ref_hdr) = headers.get(header::REFERER).and_then(|v| v.to_str().ok()) {
        let rewritten = if let Some(ref local_url) = local_origin_url {
            rewrite_matching_origin_url(ref_hdr, local_url, &up_origin_str)
        } else {
            ref_hdr.to_string()
        };
        builder = builder.header(reqwest::header::REFERER, rewritten);
    }

    const FORWARD_HEADERS: [&str; 8] = [
        "accept",
        "accept-language",
        "content-type",
        "range",
        "if-none-match",
        "if-modified-since",
        "cache-control",
        "pragma",
    ];
    for key in FORWARD_HEADERS {
        if let Some(v) = headers.get(key).and_then(|v| v.to_str().ok()) {
            builder = builder.header(key, v);
        }
    }
    for (k, v) in headers {
        let kl = k.as_str().to_ascii_lowercase();
        if kl.starts_with("x-") && !is_blocked_forward_x_header(&kl) {
            if let Ok(vs) = v.to_str() {
                builder = builder.header(k.as_str(), vs);
            }
        }
    }

    let authenticated = session.cookie.is_some();
    if let Some(cookie) = session.cookie {
        builder = builder.header(reqwest::header::COOKIE, cookie);
    }

    if !body.is_empty() {
        builder = builder.body(body);
    }

    let mut epoch = session.generation;
    if state.auth.generation() != epoch {
        return session_changed(&method);
    }
    let send = client.send_with_retry_guard(builder, || state.auth.generation() == epoch);
    let mut resp = match tokio::time::timeout(Duration::from_secs(90), send).await {
        Ok(Ok(r)) => r,
        _ if state.auth.generation() != epoch => return session_changed(&method),
        _ => return offline(),
    };

    if epoch != state.auth.generation() {
        return session_changed(&method);
    }

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let set_cookies: Vec<String> = resp
        .headers()
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok().map(|s| s.to_string()))
        .collect();
    let mut deferred_refresh = None;
    if !set_cookies.is_empty() {
        let prev_epoch = epoch;
        match state
            .auth
            .apply_response_cookies(epoch, set_cookies.iter().map(String::as_str))
        {
            Ok(Some(new_epoch)) => {
                epoch = new_epoch;
                if new_epoch != prev_epoch {
                    deferred_refresh = Some(DeferredAuthRefresh {
                        state: Arc::clone(state),
                        epoch: new_epoch,
                        notify_changed: true,
                    });
                }
            }
            Ok(None) => return session_changed(&method),
            Err(_) => {
                return build_response(
                    &method,
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "application/json",
                    br#"{"error":"unable to persist session"}"#.to_vec(),
                    &[("Cache-Control", "no-store".into())],
                )
            }
        }
    }
    let mut content_type = String::new();
    let mut out_headers: Vec<(String, String)> = Vec::new();
    let mut has_cache_control = false;

    const PASS_THROUGH: [&str; 8] = [
        "content-range",
        "accept-ranges",
        "content-disposition",
        "etag",
        "last-modified",
        "cache-control",
        "vary",
        "retry-after",
    ];
    for (k, v) in resp.headers() {
        let kl = k.as_str().to_ascii_lowercase();
        let Ok(vs) = v.to_str() else { continue };
        if kl == "content-type" {
            content_type = vs.to_string();
        } else if PASS_THROUGH.contains(&kl.as_str()) {
            if kl == "cache-control" {
                has_cache_control = true;
            }
            out_headers.push((k.as_str().to_string(), vs.to_string()));
        } else if kl == "location" {
            let loc = rewrite_matching_origin_url(vs, upstream_origin, &local_origin_str);
            out_headers.push(("Location".to_string(), loc));
        }
    }

    // Account credentials are injected behind a shared loopback origin. Browser caches
    // cannot distinguish these users, even with Vary: Cookie.
    if authenticated || !set_cookies.is_empty() {
        out_headers.retain(|(key, _)| !key.eq_ignore_ascii_case("cache-control"));
        out_headers.push(("Cache-Control".into(), "no-store".into()));
        has_cache_control = true;
    }
    // Proxied data must never run as an application document.
    out_headers.push((
        "Content-Security-Policy".into(),
        "sandbox; default-src 'none'; frame-ancestors 'none'".into(),
    ));

    let mime = content_type.split(';').next().unwrap_or("").trim();
    let archive = if zip_download && mime.eq_ignore_ascii_case("application/zip") {
        Some(("application/zip", MAX_LIBRARY_ZIP_BYTES))
    } else if attachment && mime.eq_ignore_ascii_case("application/x-osu-beatmap-archive") {
        Some(("application/x-osu-beatmap-archive", 50 * 1024 * 1024))
    } else {
        None
    };
    if let Some((archive_type, limit)) = archive.filter(|_| status.is_success()) {
        let response = stream_archive(resp, &method, status, &out_headers, archive_type, limit);
        return guard_response_with_refresh(
            &state.auth,
            epoch,
            &method,
            response,
            deferred_refresh,
        );
    }

    let mut payload = Vec::new();
    let mut too_large = false;
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if payload.len().saturating_add(chunk.len()) > MAX_PROXY_RESPONSE_BYTES {
                    too_large = true;
                    break;
                }
                payload.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(_) => {
                return build_response(
                    &method,
                    StatusCode::BAD_GATEWAY,
                    "application/json; charset=utf-8",
                    "{\"error\":\"读取云端响应中断，请重试\"}"
                        .as_bytes()
                        .to_vec(),
                    &[("Cache-Control", "no-store".to_string())],
                );
            }
        }
    }
    if state.auth.generation() != epoch {
        return session_changed(&method);
    }
    if too_large {
        return build_response(
            &method,
            StatusCode::BAD_GATEWAY,
            "application/json; charset=utf-8",
            "{\"error\":\"云端响应超过大小限制\"}".as_bytes().to_vec(),
            &[("Cache-Control", "no-store".to_string())],
        );
    }

    let is_me_route = target == "/api/me" || target.starts_with("/api/me?");
    if !has_cache_control && (is_me_route || target.starts_with("/api/admin/")) {
        out_headers.push(("Cache-Control".to_string(), "no-store".to_string()));
    }

    // Sync local auth state on 401, null /api/me, or explicit logout.
    if status == StatusCode::UNAUTHORIZED
        && target.starts_with("/api/")
        && state.auth.snapshot().signed_in
    {
        deferred_refresh.get_or_insert_with(|| DeferredAuthRefresh {
            state: Arc::clone(state),
            epoch,
            notify_changed: false,
        });
    } else if method == Method::GET && is_me_route && status == StatusCode::OK {
        if let Ok(doc) = serde_json::from_slice::<serde_json::Value>(&payload) {
            if doc.get("user").is_some_and(|u| u.is_null()) && state.auth.snapshot().signed_in {
                deferred_refresh.get_or_insert_with(|| DeferredAuthRefresh {
                    state: Arc::clone(state),
                    epoch,
                    notify_changed: false,
                });
            }
        }
    } else if method == Method::POST
        && target.starts_with("/api/auth/logout")
        && status.is_success()
    {
        match state.auth.clear_if_current(epoch) {
            Ok(Some(_)) => {}
            Ok(None) => return session_changed(&method),
            Err(_) => {
                return build_response(
                    &method,
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "application/json",
                    r#"{"error":"服务器已退出，但本地注销状态未保存，请重试"}"#
                        .as_bytes()
                        .to_vec(),
                    &[("Cache-Control", "no-store".into())],
                )
            }
        }
        (state.on_auth_changed)();
        // Acknowledge the completed logout without returning data from the old session.
        return build_response(
            &method,
            status,
            "application/json",
            br#"{"ok":true}"#.to_vec(),
            &[("Cache-Control", "no-store".into())],
        );
    }

    let refs: Vec<(&str, String)> = out_headers
        .iter()
        .map(|(k, v)| (k.as_str(), v.clone()))
        .collect();
    let response = build_response(&method, status, &content_type, payload, &refs);
    guard_response_with_refresh(&state.auth, epoch, &method, response, deferred_refresh)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn thumbnail_requests_share_one_decode_and_cache_failures() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = Arc::new(ThumbnailCache::new(tmp.path().to_owned()));
        let calls = Arc::new(AtomicU64::new(0));
        for (key, result) in [("good", Some(vec![7])), ("bad", None)] {
            let mut tasks = Vec::new();
            for _ in 0..12 {
                let cache = cache.clone();
                let calls = calls.clone();
                let value = result.clone();
                tasks.push(tokio::spawn(async move {
                    cache
                        .get_or_render(key, move || {
                            calls.fetch_add(1, Ordering::Relaxed);
                            std::thread::sleep(Duration::from_millis(20));
                            value
                        })
                        .await
                }));
            }
            for task in tasks {
                assert_eq!(
                    tokio::time::timeout(Duration::from_secs(3), task)
                        .await
                        .unwrap()
                        .unwrap(),
                    result
                );
            }
        }
        assert_eq!(calls.load(Ordering::Relaxed), 2);
        assert!(cache.thumb_in_flight.lock().unwrap().is_empty());
        assert!(cache.get_or_render("bad", || panic!()).await.is_none());
        cache.thumb_neg.lock().unwrap().insert("bad".into(), 0);
        assert_eq!(
            cache.get_or_render("bad", || Some(vec![8])).await,
            Some(vec![8])
        );
        for i in 0..520 {
            cache.record_failure(i.to_string());
        }
        assert_eq!(cache.thumb_neg.lock().unwrap().len(), 512);
    }

    #[tokio::test]
    async fn cancelled_request_keeps_running_decode_singleflight() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = Arc::new(ThumbnailCache::new(tmp.path().to_owned()));
        let leader = cache.clone();
        let (started, ready) = tokio::sync::oneshot::channel();
        let (resume, paused) = std::sync::mpsc::channel();
        let task = tokio::spawn(async move {
            leader
                .get_or_render("active", move || {
                    started.send(()).unwrap();
                    paused.recv_timeout(Duration::from_secs(5)).unwrap();
                    Some(vec![4])
                })
                .await
        });
        ready.await.unwrap();
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(cache.thumb_in_flight.lock().unwrap().contains_key("active"));
        let other = cache.clone();
        let follower =
            tokio::spawn(async move { other.get_or_render("active", || Some(vec![5])).await });
        tokio::task::yield_now().await;
        resume.send(()).unwrap();
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(5), follower)
                .await
                .unwrap()
                .unwrap(),
            Some(vec![4])
        );
        assert!(cache.thumb_in_flight.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn thumbnail_panic_and_cancel_release_the_flight() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = Arc::new(ThumbnailCache::new(tmp.path().to_owned()));
        assert!(cache
            .get_or_render("panic", || panic!("decode"))
            .await
            .is_none());
        assert!(cache.thumb_in_flight.lock().unwrap().is_empty());
        let permits = cache
            .thumb_sem
            .acquire_many(THUMB_DECODE_CONCURRENCY as u32)
            .await
            .unwrap();
        let leader = cache.clone();
        let job = tokio::spawn(async move { leader.get_or_render("retry", || None).await });
        tokio::time::timeout(Duration::from_secs(2), async {
            while cache.thumb_in_flight.lock().unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        job.abort();
        assert!(job.await.unwrap_err().is_cancelled());
        drop(permits);
        assert!(cache.thumb_in_flight.lock().unwrap().is_empty());
        assert_eq!(
            cache.get_or_render("retry", || Some(vec![1])).await,
            Some(vec![1])
        );
    }

    #[tokio::test]
    async fn upstream_proxy_replay_preserves_request_and_honors_session_changes() {
        use crate::net_proxy::{ProxyAwareClientPool, ProxyConfig};
        use reqwest::dns::{Addrs, Name, Resolve, Resolving};
        use tokio::sync::{oneshot, Mutex};

        struct GatedProxyResolver {
            upstream_addr: SocketAddr,
            dead_proxy_addr: SocketAddr,
            gate: Mutex<Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>>,
        }
        impl Resolve for GatedProxyResolver {
            fn resolve(&self, name: Name) -> Resolving {
                let host = name.as_str().to_owned();
                let upstream_addr = self.upstream_addr;
                let dead_proxy_addr = self.dead_proxy_addr;
                let gate = self.gate.try_lock().ok().and_then(|mut g| g.take());
                Box::pin(async move {
                    if host == "dead-proxy.test" {
                        if let Some((started_tx, released)) = gate {
                            let _ = started_tx.send(());
                            let _ = released.await;
                        }
                        let addrs: Addrs = Box::new(std::iter::once(dead_proxy_addr));
                        Ok(addrs)
                    } else {
                        let addrs: Addrs = Box::new(std::iter::once(upstream_addr));
                        Ok(addrs)
                    }
                })
            }
        }

        for change_session in [false, true] {
            let origin = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = origin.local_addr().unwrap();
            let origin_url =
                url::Url::parse(&format!("http://upstream.test:{}", addr.port())).unwrap();
            let expected_origin = origin_url.origin().ascii_serialization();
            let requests = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let counted = requests.clone();
            let upstream = Router::new().route(
                "/api/check",
                axum::routing::post(move |headers: http::HeaderMap, body: Bytes| {
                    counted.fetch_add(1, Ordering::SeqCst);
                    assert_eq!(headers[header::COOKIE], "osl_session=first");
                    assert_eq!(headers[header::ORIGIN], expected_origin);
                    assert_eq!(
                        headers[header::REFERER],
                        format!("{expected_origin}/source")
                    );
                    assert_eq!(headers[header::CONTENT_TYPE], "application/octet-stream");
                    assert_eq!(headers["x-request-id"], "retry");
                    assert!(headers.get(EXPECTED_SESSION_HEADER).is_none());
                    assert_eq!(body.as_ref(), &[0, 255, 3]);
                    async { "ok" }
                }),
            );
            let serving = tokio::spawn(async move { axum::serve(origin, upstream).await.unwrap() });
            let dead_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_proxy_addr = dead_proxy.local_addr().unwrap();
            drop(dead_proxy);
            let (started_tx, started) = oneshot::channel();
            let (release, released) = oneshot::channel();
            let resolver = Arc::new(GatedProxyResolver {
                upstream_addr: addr,
                dead_proxy_addr,
                gate: Mutex::new(Some((started_tx, released))),
            });
            let proxy_url = format!("http://dead-proxy.test:{}", dead_proxy_addr.port());
            let pool = ProxyAwareClientPool::with_snapshot_provider(
                Arc::new(move |b| b.dns_resolver(resolver.clone())),
                Arc::new(move || ProxyConfig {
                    all_proxy: Some(proxy_url.clone()),
                    ..Default::default()
                }),
            );
            let tmp = tempfile::tempdir().unwrap();
            let auth = AuthManager::with_http(tmp.path().into(), origin_url, pool).unwrap();
            auth.absorb_set_cookies(["osl_session=first; Path=/"])
                .unwrap();
            let server = start_local_server(
                0,
                tmp.path().into(),
                tmp.path().join("midi"),
                tmp.path().join("thumb"),
                auth.clone(),
                String::new(),
                String::new(),
                String::new(),
                Arc::new(LocalSoundCache::load(
                    tmp.path().join("state.json"),
                    tmp.path().join("hs"),
                )),
                Arc::new(|_| None),
                Arc::new(|| {}),
            )
            .await
            .unwrap();
            let req = Request::builder()
                .method(Method::POST)
                .uri("/api/check")
                .header(header::HOST, format!("127.0.0.1:{}", server.port))
                .header(header::ORIGIN, server.origin())
                .header(header::REFERER, format!("{}/source", server.origin()))
                .header(
                    header::COOKIE,
                    format!("hsb_local_token={}", server.session_token),
                )
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .header("x-request-id", "retry")
                .header(EXPECTED_SESSION_HEADER, auth.generation())
                .body(Body::from(vec![0, 255, 3]))
                .unwrap();
            let work = tokio::spawn(dispatch_request(State(server), req));
            tokio::time::timeout(Duration::from_secs(2), started)
                .await
                .unwrap()
                .unwrap();
            if change_session {
                auth.absorb_set_cookies(["osl_session=second; Path=/"])
                    .unwrap();
            }
            release.send(()).unwrap();
            let res = work.await.unwrap();
            assert_eq!(
                requests.load(Ordering::SeqCst),
                usize::from(!change_session)
            );
            assert_eq!(
                res.status(),
                if change_session {
                    StatusCode::UNAUTHORIZED
                } else {
                    StatusCode::OK
                }
            );
            serving.abort();
        }
    }

    #[tokio::test]
    async fn proxy_keeps_initial_account_while_waiting_for_body() {
        use axum::routing::post;
        use tokio::sync::oneshot;

        let sent = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = sent.clone();
        let upstream = Router::new().route(
            "/api/check",
            post(move |headers: axum::http::HeaderMap| {
                let counter = counter.clone();
                async move {
                    counter.fetch_add(1, Ordering::SeqCst);
                    assert!(headers.get(EXPECTED_SESSION_HEADER).is_none());
                    assert_eq!(headers[header::COOKIE], "osl_session=b");
                    ([(header::CACHE_CONTROL, "public, max-age=60")], "ok")
                }
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = url::Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let task = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
        let tmp = tempfile::tempdir().unwrap();
        let auth = AuthManager::new(tmp.path().into(), url).unwrap();
        auth.absorb_set_cookies(["osl_session=a; Path=/"]).unwrap();
        let first = auth.generation();
        let server = start_local_server(
            0,
            tmp.path().into(),
            tmp.path().join("MidiTimbres"),
            tmp.path().join("thumbs"),
            auth.clone(),
            String::new(),
            String::new(),
            String::new(),
            Arc::new(LocalSoundCache::load(
                tmp.path().join("state.json"),
                tmp.path().join("Hitsound"),
            )),
            Arc::new(|_| None),
            Arc::new(|| {}),
        )
        .await
        .unwrap();
        let request = || {
            Request::builder()
                .method(Method::POST)
                .uri("/api/check")
                .header(header::HOST, format!("127.0.0.1:{}", server.port))
                .header(header::ORIGIN, server.origin())
                .header(
                    header::COOKIE,
                    format!("hsb_local_token={}", server.session_token),
                )
        };
        let (started_tx, started) = oneshot::channel();
        let (release, released) = oneshot::channel();
        let body = Body::from_stream(futures_util::stream::once(async move {
            let _ = started_tx.send(());
            released.await.unwrap();
            Ok::<_, std::io::Error>(Bytes::from_static(b"ok"))
        }));
        let old = tokio::spawn(dispatch_request(
            State(server.clone()),
            request().body(body).unwrap(),
        ));
        started.await.unwrap();
        auth.absorb_set_cookies(["osl_session=b; Path=/"]).unwrap();
        release.send(()).unwrap();
        assert_eq!(old.await.unwrap().status(), StatusCode::UNAUTHORIZED);
        // A later native download/retry cannot acquire the replacement account either.
        let stale = request()
            .header(EXPECTED_SESSION_HEADER, first)
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            dispatch_request(State(server.clone()), stale)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(sent.load(Ordering::SeqCst), 0);
        let valid = request()
            .header(EXPECTED_SESSION_HEADER, auth.generation())
            .body(Body::empty())
            .unwrap();
        let res = dispatch_request(State(server.clone()), valid).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            axum::body::to_bytes(res.into_body(), 16)
                .await
                .unwrap()
                .as_ref(),
            b"ok"
        );
        assert_eq!(sent.load(Ordering::SeqCst), 1);
        task.abort();
    }

    #[tokio::test]
    async fn sensitive_response_stops_delivering_chunks_after_account_change() {
        use futures_util::StreamExt;
        let tmp = tempfile::tempdir().unwrap();
        let auth = AuthManager::new(
            tmp.path().into(),
            url::Url::parse("https://hitsoundbox.com").unwrap(),
        )
        .unwrap();
        let epoch = auth.generation();
        let body = Body::from_stream(futures_util::stream::iter(
            (*b"ab").map(|b| Ok::<_, std::io::Error>(Bytes::from(vec![b]))),
        ));
        let response = guard_response(&auth, epoch, &Method::GET, Response::new(body));
        let mut stream = response.into_body().into_data_stream();
        assert_eq!(stream.next().await.unwrap().unwrap().as_ref(), b"a");
        assert!(auth.clear_if_current(epoch).unwrap().is_some());
        assert!(stream.next().await.unwrap().is_err());
        assert_eq!(
            guard_response(&auth, epoch, &Method::GET, Response::new(Body::empty())).status(),
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn library_zip_flows_before_completion_and_past_generic_response_limit() {
        check_archive_stream("/api/libraries/42/download.zip", "application/zip", 257).await;
    }

    #[tokio::test]
    async fn review_attachments_deliver_before_upstream_finishes() {
        for path in [
            "/api/mod-queues/submissions/abcd-123/osz",
            "/api/events/newcomer/submissions/abcdef/osz",
            "/api/events/posts/abc-123/review/submissions/def-456/osz",
        ] {
            check_archive_stream(path, "application/x-osu-beatmap-archive", 2).await;
        }
        assert!(!is_review_osz_path(
            "/api/mod-queues/submissions/abcd/extra/osz"
        ));
    }

    #[tokio::test]
    #[ignore = "real loopback transfer lasting over 90 seconds"]
    async fn review_attachment_survives_sustained_slow_transfer() {
        let started = std::time::Instant::now();
        exercise_archive_stream(
            "/api/events/posts/weak-net/review/submissions/slow/osz",
            "application/x-osu-beatmap-archive",
            100,
            512 * 1024,
            Duration::from_secs(1),
        )
        .await;
        assert!(started.elapsed() >= Duration::from_secs(90));
        eprintln!("50 MiB streamed in {:.2}s", started.elapsed().as_secs_f64());
    }

    async fn check_archive_stream(path: &'static str, mime: &'static str, chunks: usize) {
        exercise_archive_stream(path, mime, chunks, 1024 * 1024, Duration::ZERO).await;
    }

    async fn exercise_archive_stream(
        path: &'static str,
        mime: &'static str,
        chunks: usize,
        bytes: usize,
        delay: Duration,
    ) {
        use axum::routing::get;
        let gate = Arc::new(tokio::sync::Notify::new());
        let gate_up = gate.clone();
        let upstream = Router::new().route(
            path,
            get(move || {
                let gate = gate_up.clone();
                async move {
                    let stream = futures_util::stream::unfold(
                        (0usize, gate, Bytes::from(vec![7; bytes])),
                        move |(n, gate, chunk)| async move {
                            if n == 1 {
                                gate.notified().await;
                            }
                            if n == chunks {
                                return None;
                            }
                            if n > 0 && !delay.is_zero() {
                                tokio::time::sleep(delay).await;
                            }
                            Some((Ok::<_, std::io::Error>(chunk.clone()), (n + 1, gate, chunk)))
                        },
                    );
                    Response::builder()
                        .header(header::CONTENT_TYPE, mime)
                        .header(
                            header::CONTENT_DISPOSITION,
                            "attachment; filename=library.zip",
                        )
                        .body(Body::from_stream(stream))
                        .unwrap()
                }
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream = (
            format!("http://{}", listener.local_addr().unwrap()),
            tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() }),
        );
        let tmp = tempfile::tempdir().unwrap();
        let auth =
            AuthManager::new(tmp.path().to_owned(), url::Url::parse(&upstream.0).unwrap()).unwrap();
        let cache = Arc::new(LocalSoundCache::load(
            tmp.path().join("cache.json"),
            tmp.path().join("Hitsound"),
        ));
        let server = start_local_server(
            0,
            tmp.path().into(),
            tmp.path().join("MidiTimbres"),
            tmp.path().join("thumbs"),
            auth,
            String::new(),
            String::new(),
            String::new(),
            cache,
            Arc::new(|_| None),
            Arc::new(|| {}),
        )
        .await
        .unwrap();
        let client = reqwest::Client::new();
        let get = client
            .get(format!("{}{path}", server.origin()))
            .header(
                "Cookie",
                format!("hsb_local_token={}", server.session_token),
            )
            .send();
        let mut resp = tokio::time::timeout(Duration::from_secs(5), get)
            .await
            .unwrap()
            .unwrap();
        assert!(resp.status().is_success());
        assert_eq!(resp.headers()[header::CONTENT_TYPE], mime);
        assert!(resp.headers().contains_key(header::CONTENT_DISPOSITION));
        assert!(resp.headers().contains_key("Content-Security-Policy"));
        let first = tokio::time::timeout(Duration::from_secs(5), resp.chunk())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(first.iter().all(|&byte| byte == 7));
        let mut size = first.len();
        gate.notify_one();
        while let Some(chunk) = resp.chunk().await.unwrap() {
            assert!(chunk.iter().all(|&byte| byte == 7));
            size += chunk.len();
        }
        assert_eq!(size, chunks * bytes);
        upstream.1.abort();
    }

    #[test]
    fn parses_byte_ranges_safely() {
        assert_eq!(parse_byte_range("bytes=0-99", 500), Some((0, 99)));
        assert_eq!(parse_byte_range("bytes=100-", 500), Some((100, 499)));
        assert_eq!(parse_byte_range("bytes=-50", 500), Some((450, 499)));
        assert_eq!(parse_byte_range("bytes=0-9999", 500), Some((0, 499)));
        assert_eq!(parse_byte_range("bytes=500-600", 500), None);
        assert_eq!(parse_byte_range("bytes=200-100", 500), None);
        assert_eq!(parse_byte_range("bytes=0-10, 20-30", 500), None);
    }

    #[test]
    fn rejects_traversal_and_matches_exact_cookie_tokens() {
        assert!(has_suspicious_path_segments("/a/../b"));
        assert!(has_suspicious_path_segments("/a/%2e%2e/b"));
        assert!(has_suspicious_path_segments("/a\\b"));
        assert!(!has_suspicious_path_segments(
            "/samples/official/v2/normal-hitnormal.wav"
        ));

        assert!(cookie_has_exact_value(
            "foo=1; hsb_local_token=abc123; bar=2",
            "hsb_local_token",
            "abc123"
        ));
        assert!(!cookie_has_exact_value(
            "hsb_local_token=abc1234",
            "hsb_local_token",
            "abc123"
        ));
    }

    #[test]
    fn checks_blocked_forward_headers_and_proxy_prefixes() {
        assert!(is_blocked_forward_x_header("x-forwarded-for"));
        assert!(is_blocked_forward_x_header("cf-connecting-ip"));
        assert!(!is_blocked_forward_x_header("x-requested-with"));
        assert!(is_proxy_prefix("/api/me"));
        assert!(is_proxy_prefix("/api/live/rooms"));
        assert!(is_proxy_prefix("/community/12/a.wav"));
        assert!(!is_proxy_prefix("/editor"));
    }

    #[tokio::test]
    async fn disk_media_streams_exact_ranges_and_head_preserves_length() {
        use axum::body::to_bytes;
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("preview.ogg");
        fs::write(&path, b"abcdefgh").unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(header::RANGE, HeaderValue::from_static("bytes=2-5"));
        for method in [Method::HEAD, Method::GET] {
            let res = serve_disk_file(
                &method,
                &path,
                &headers,
                "no-store",
                DiskFileMode::Sandboxed,
            )
            .await;
            assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(res.headers()[header::CONTENT_LENGTH], "4");
            assert_eq!(res.headers()[header::CONTENT_RANGE], "bytes 2-5/8");
            assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
            assert!(res.headers().contains_key(header::CONTENT_SECURITY_POLICY));
            let body = to_bytes(res.into_body(), 8).await.unwrap();
            assert_eq!(
                &body[..],
                if method == Method::HEAD {
                    &b""[..]
                } else {
                    &b"cdef"[..]
                }
            );
        }
        fs::write(&path, []).unwrap();
        let res = serve_disk_file(&Method::GET, &path, &headers, "", DiskFileMode::Standard).await;
        assert_eq!(res.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(res.headers()[header::CONTENT_RANGE], "bytes */0");
    }

    #[tokio::test]
    async fn idle_server_releases_expired_local_imports() {
        let tmp = tempfile::tempdir().unwrap();
        let server = start_local_server(
            0,
            tmp.path().into(),
            tmp.path().join("midi"),
            tmp.path().join("thumb"),
            AuthManager::new(
                tmp.path().into(),
                url::Url::parse("https://hitsoundbox.com").unwrap(),
            )
            .unwrap(),
            String::new(),
            String::new(),
            String::new(),
            Arc::new(LocalSoundCache::load(
                tmp.path().join("cache.json"),
                tmp.path().join("Hitsound"),
            )),
            Arc::new(|_| None),
            Arc::new(|| {}),
        )
        .await
        .unwrap();
        let expired = server.register_local_import(vec![1], "");
        let fresh = server.register_local_import(vec![2], "");
        let key = expired.rsplit('/').next().unwrap();
        let bytes = {
            let mut imports = server.local_imports.lock().unwrap();
            let entry = imports.get_mut(key).unwrap();
            entry.expires_ms = 0;
            entry.bytes.clone()
        };
        tokio::time::timeout(Duration::from_secs(2), async {
            while !bytes.is_unique() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("idle cleanup must release the buffer");
        let imports = server.local_imports.lock().unwrap();
        assert!(!imports.contains_key(key));
        assert!(imports.contains_key(fresh.rsplit('/').next().unwrap()));
    }

    #[tokio::test]
    async fn spa_routes_never_cache_html_when_asset_resolver_falls_back() {
        let tmp = tempfile::tempdir().unwrap();
        let auth = AuthManager::new(
            tmp.path().to_path_buf(),
            url::Url::parse("https://hitsoundbox.com").unwrap(),
        )
        .unwrap();
        // Simulate Tauri v2 AssetResolver::get(), which falls back to index.html (text/html)
        // for any non-existent path such as "editor" or "assets/missing.js".
        let worker = std::thread::current().id();
        let asset_lookup: AssetLookupFn = Arc::new(move |rel: &str| {
            assert_ne!(
                worker,
                std::thread::current().id(),
                "lookup blocked async worker: {rel}"
            );
            match rel {
                "assets/index-NEW.js" => Some((
                    b"console.log('new')".to_vec(),
                    "application/javascript".to_string(),
                )),
                "favicon.svg" => Some((b"<svg/>".to_vec(), "image/svg+xml".to_string())),
                _ => Some((
                    b"<!doctype html><script src=\"/assets/index-NEW.js\"></script>".to_vec(),
                    "text/html".to_string(),
                )),
            }
        });

        let server = start_local_server(
            0,
            tmp.path().to_path_buf(),
            tmp.path().join("MidiTimbres"),
            tmp.path().join("thumb_cache"),
            auth,
            String::new(),
            String::new(),
            String::new(),
            Arc::new(LocalSoundCache::load(
                tmp.path().join("local_sound_cache.json"),
                tmp.path().join("Hitsound"),
            )),
            asset_lookup,
            Arc::new(|| {}),
        )
        .await
        .unwrap();

        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        // 1. /editor must flow to Step 6 with no-store, CSP, and utf-8 HTML
        let resp = client
            .get(format!("{}/editor", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("no-store, no-cache, must-revalidate")
        );
        let csp = resp
            .headers()
            .get("content-security-policy")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(
            csp.contains("script-src 'self' 'wasm-unsafe-eval' blob:"),
            "CSP script-src must allow 'wasm-unsafe-eval' and blob: for signalsmith-stretch AudioWorklet, got: {csp}"
        );
        let connect_src = csp
            .split(';')
            .map(str::trim)
            .find(|directive| directive.starts_with("connect-src "))
            .unwrap_or("");
        let connect_tokens: Vec<&str> = connect_src.split_whitespace().collect();
        assert!(
            connect_tokens.contains(&"https://live.hitsoundbox.com")
                && connect_tokens.contains(&"wss://live.hitsoundbox.com"),
            "CSP connect-src must allow live.hitsoundbox.com https/wss, got: {connect_src}"
        );
        assert!(resp.headers().contains_key("set-cookie"));
        assert!(resp.text().await.unwrap().contains("index-NEW.js"));

        // 2. /index.html must also never be cached with max-age=3600
        let resp_index = client
            .get(format!("{}/index.html", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(resp_index.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp_index
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("no-store, no-cache, must-revalidate")
        );

        // 3. Real hashed asset still gets immutable caching
        let resp_js = client
            .get(format!("{}/assets/index-NEW.js", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(resp_js.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp_js
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=31536000, immutable")
        );

        // 4. Missing /assets/*.js must return 404 (not fallback index.html)
        let resp_missing = client
            .get(format!("{}/assets/old-missing.js", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(resp_missing.status(), reqwest::StatusCode::NOT_FOUND);
        assert_eq!(
            resp_missing
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );

        // 5. Bootstrap issues Clear-Site-Data: "cache" and a cache-busting redirect
        let resp_boot = client
            .get(server.bootstrap_url("/editor"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp_boot.status(), reqwest::StatusCode::FOUND);
        let loc = resp_boot
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(
            loc.starts_with("/editor?_hsb_boot="),
            "unexpected loc: {loc}"
        );
        assert_eq!(
            resp_boot
                .headers()
                .get("clear-site-data")
                .and_then(|v| v.to_str().ok()),
            Some("\"cache\"")
        );
    }

    #[tokio::test]
    async fn local_beatmap_media_serves_cached_jpeg_thumbnails_when_width_requested() {
        let tmp = tempfile::tempdir().unwrap();
        let songs = tmp.path().join("Songs");
        let map_dir = songs.join("100 Test");
        fs::create_dir_all(&map_dir).unwrap();
        let bg = map_dir.join("bg.png");

        // Create a 1024x576 RGBA PNG to test downscaling + alpha compositing onto JPEG.
        let mut rgba = image::RgbaImage::new(1024, 576);
        for px in rgba.pixels_mut() {
            *px = image::Rgba([255, 102, 171, 200]);
        }
        rgba.save(&bg).unwrap();

        let thumb_dir = tmp.path().join("thumb_cache");
        let auth = AuthManager::new(
            tmp.path().to_path_buf(),
            url::Url::parse("https://hitsoundbox.com").unwrap(),
        )
        .unwrap();
        let server = start_local_server(
            0,
            tmp.path().to_path_buf(),
            tmp.path().join("MidiTimbres"),
            thumb_dir.clone(),
            auth,
            songs.to_string_lossy().replace('\\', "/"),
            String::new(),
            String::new(),
            Arc::new(LocalSoundCache::load(
                tmp.path().join("local_sound_cache.json"),
                tmp.path().join("Hitsound"),
            )),
            Arc::new(|_| None),
            Arc::new(|| {}),
        )
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let bg_str = bg.to_string_lossy().replace('\\', "/");
        let encoded =
            percent_encoding::utf8_percent_encode(&bg_str, percent_encoding::NON_ALPHANUMERIC);
        let url = format!(
            "{}/__desktop/local-beatmap-media?path={encoded}&w=256",
            server.origin()
        );
        let resp = client
            .get(&url)
            .header(
                "Cookie",
                format!("hsb_local_token={}", server.session_token),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("image/jpeg")
        );
        let bytes = resp.bytes().await.unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!(decoded.width(), 256);
        assert_eq!(decoded.height(), 144);
        assert!(fs::read_dir(&thumb_dir).unwrap().count() == 1);

        // Second request hits L1 memory cache and returns identical bytes.
        let resp2 = client
            .get(&url)
            .header(
                "Cookie",
                format!("hsb_local_token={}", server.session_token),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(resp2.bytes().await.unwrap(), bytes);

        for len in [
            8 * 1024 * 1024,
            8 * 1024 * 1024 + 1,
            MAX_THUMB_SOURCE_BYTES + 1,
        ] {
            fs::File::create(&bg).unwrap().set_len(len).unwrap();
            let failed = client
                .get(&url)
                .header(
                    "Cookie",
                    format!("hsb_local_token={}", server.session_token),
                )
                .send()
                .await
                .unwrap();
            let head = client
                .head(&url)
                .header(
                    "Cookie",
                    format!("hsb_local_token={}", server.session_token),
                )
                .send()
                .await
                .unwrap();
            assert_eq!(head.status(), failed.status());
            assert_eq!(
                head.headers()["cache-control"],
                failed.headers()["cache-control"]
            );
            assert!(head.bytes().await.unwrap().is_empty());
            if len <= 8 * 1024 * 1024 {
                assert_eq!(failed.status(), reqwest::StatusCode::OK);
                assert_eq!(failed.bytes().await.unwrap().len() as u64, len);
            } else {
                assert_eq!(failed.status(), reqwest::StatusCode::PAYLOAD_TOO_LARGE);
                assert_eq!(failed.headers()["cache-control"], "private, max-age=60");
            }
        }
    }

    #[tokio::test]
    async fn local_sound_cache_intercepts_and_supports_bypass_header() {
        let tmp = tempfile::tempdir().unwrap();
        let hitsound_root = tmp.path().join("Hitsound");
        let pack_dir = hitsound_root.join("PlayerA").join("MyPack");
        fs::create_dir_all(&pack_dir).unwrap();
        let local_wav = pack_dir.join("hit 1.wav");
        fs::write(&local_wav, b"LOCAL_WAV_BYTES").unwrap();

        let cache = Arc::new(LocalSoundCache::load(
            tmp.path().join("local_sound_cache.json"),
            hitsound_root,
        ));
        cache
            .reconcile_user_sounds(serde_json::from_value(serde_json::json!({
                "userKey": "user:42", "username": "PlayerA",
                "libraries": [{"id":5,"visibility":"public","owner_id":42,"status":"visible","verification_status":"approved"}],
                "filesByLibrary": {},
                "items": [{"url":"/community/5/hit%201.wav","relativePath":"MyPack/hit 1.wav","size":15}]
            })).unwrap())
            .unwrap();

        let auth = AuthManager::new(
            tmp.path().to_path_buf(),
            url::Url::parse("http://127.0.0.1:9").unwrap(),
        )
        .unwrap();
        let server = start_local_server(
            0,
            tmp.path().to_path_buf(),
            tmp.path().join("MidiTimbres"),
            tmp.path().join("thumb_cache"),
            auth,
            String::new(),
            String::new(),
            String::new(),
            cache,
            Arc::new(|_| None),
            Arc::new(|| {}),
        )
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let url = format!("{}/community/5/hit%201.wav", server.origin());

        // Normal request hits local disk with X-HSB-Local-Hit: 1 and Cache-Control: no-store
        let hit_resp = client
            .get(&url)
            .header(
                "Cookie",
                format!("hsb_local_token={}", server.session_token),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(hit_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            hit_resp
                .headers()
                .get("x-hsb-local-hit")
                .and_then(|v| v.to_str().ok()),
            Some("1")
        );
        assert_eq!(
            hit_resp
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        assert_eq!(hit_resp.bytes().await.unwrap().as_ref(), b"LOCAL_WAV_BYTES");

        // Bypass header skips local disk and reaches upstream proxy (offline -> 503)
        let bypass_resp = client
            .get(&url)
            .header(
                "Cookie",
                format!("hsb_local_token={}", server.session_token),
            )
            .header(BYPASS_LOCAL_SOUND_HEADER, "1")
            .send()
            .await
            .unwrap();
        assert_eq!(
            bypass_resp.status(),
            reqwest::StatusCode::SERVICE_UNAVAILABLE
        );

        // Deleting the local file makes normal requests fall back to upstream proxy
        fs::remove_file(&local_wav).unwrap();
        let fallback_resp = client
            .get(&url)
            .header(
                "Cookie",
                format!("hsb_local_token={}", server.session_token),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(
            fallback_resp.status(),
            reqwest::StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[test]
    fn rewrites_only_exact_origin_matches_on_referer_and_location() {
        let upstream = url::Url::parse("https://hitsoundbox.com").unwrap();
        assert_eq!(
            rewrite_matching_origin_url(
                "https://hitsoundbox.com/editor?room=1#top",
                &upstream,
                "http://127.0.0.1:18473",
            ),
            "http://127.0.0.1:18473/editor?room=1#top"
        );
        // Must NOT rewrite lookalike domain prefixes such as hitsoundbox.com.evil.com
        assert_eq!(
            rewrite_matching_origin_url(
                "https://hitsoundbox.com.evil.com/phish",
                &upstream,
                "http://127.0.0.1:18473",
            ),
            "https://hitsoundbox.com.evil.com/phish"
        );
    }

    #[tokio::test]
    async fn non_assets_spa_static_file_uses_no_cache_and_cookie_rotation_notifies_auth_changed() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let upstream_app = Router::new()
            .route(
                "/api/rotate",
                axum::routing::get(|| async {
                    axum::response::Response::builder()
                        .status(StatusCode::OK)
                        .header(header::SET_COOKIE, "osl_session=rotated_token; Path=/")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(r#"{"ok":true}"#))
                        .unwrap()
                }),
            )
            .route(
                "/api/me",
                axum::routing::get(|| async {
                    axum::response::Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            r#"{"user":{"id":1,"osu_id":1,"username":"u","avatar":null,"role":"user","status":"active"}}"#,
                        ))
                        .unwrap()
                }),
            );
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(upstream_listener, upstream_app).await.unwrap();
        });

        let temp = tempfile::tempdir().unwrap();
        let origin_url = reqwest::Url::parse(&format!("http://{}", upstream_addr)).unwrap();
        let auth = AuthManager::new(temp.path().to_path_buf(), origin_url).unwrap();
        auth.absorb_set_cookies(["osl_session=initial_token; Path=/"])
            .unwrap();
        let auth_events = Arc::new(AtomicUsize::new(0));
        let auth_events_cb = Arc::clone(&auth_events);
        let cache = Arc::new(LocalSoundCache::load(
            temp.path().join("cache.json"),
            temp.path().join("hs"),
        ));
        let server = start_local_server(
            0,
            temp.path().to_path_buf(),
            temp.path().join("MidiTimbres"),
            temp.path().join("hs"),
            auth,
            String::new(),
            String::new(),
            String::new(),
            cache,
            Arc::new(|rel| {
                if rel == "manifest.webmanifest" {
                    Some((b"{}".to_vec(), "application/manifest+json".into()))
                } else {
                    None
                }
            }),
            Arc::new(move || {
                auth_events_cb.fetch_add(1, Ordering::SeqCst);
            }),
        )
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let manifest_resp = client
            .get(format!("{}/manifest.webmanifest", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(manifest_resp.status(), StatusCode::OK);
        assert_eq!(
            manifest_resp
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-cache")
        );

        let rotate_resp = client
            .get(format!("{}/api/rotate", server.origin()))
            .header("Origin", server.origin())
            .header(
                "Cookie",
                format!("hsb_local_token={}", server.session_token),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(rotate_resp.status(), StatusCode::OK);
        assert!(
            auth_events.load(Ordering::SeqCst) >= 1,
            "cookie rotation must notify frontend via on_auth_changed"
        );
    }

    #[tokio::test]
    async fn range_request_exceeding_max_disk_serve_bytes_is_rejected_with_413() {
        let temp = tempfile::tempdir().unwrap();
        let big = temp.path().join("huge.bin");
        let file = std::fs::File::create(&big).unwrap();
        file.set_len((MAX_DISK_SERVE_BYTES as u64) + 1024).unwrap();
        drop(file);
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            header::RANGE,
            format!("bytes=0-{}", MAX_DISK_SERVE_BYTES).parse().unwrap(),
        );
        let resp = serve_disk_file(
            &Method::GET,
            &big,
            &headers,
            "no-store",
            DiskFileMode::Standard,
        )
        .await;
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn cookie_rotation_defers_auth_refresh_until_delayed_response_body_completes() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let me_calls = Arc::new(AtomicUsize::new(0));
        let me_calls_srv = Arc::clone(&me_calls);
        let me_done = Arc::new(tokio::sync::Notify::new());
        let me_done_srv = Arc::clone(&me_done);
        let me_calls_body = Arc::clone(&me_calls);
        let upstream_app = Router::new()
            .route(
                "/api/rotate-slow",
                axum::routing::get(move || {
                    let me_calls_body = Arc::clone(&me_calls_body);
                    async move {
                        let stream = futures_util::stream::unfold(0u8, move |step| {
                            let me_calls_body = Arc::clone(&me_calls_body);
                            async move {
                                match step {
                                    0 => Some((Ok::<Bytes, std::io::Error>(Bytes::from_static(b"chunk1-")), 1)),
                                    1 => {
                                        tokio::time::sleep(Duration::from_millis(80)).await;
                                        // Refresh must not have fired while response body is still streaming.
                                        let seen = me_calls_body.load(Ordering::SeqCst);
                                        let tail = format!("chunk2(me={seen})");
                                        Some((Ok::<Bytes, std::io::Error>(Bytes::from(tail)), 2))
                                    }
                                    _ => None,
                                }
                            }
                        });
                        axum::response::Response::builder()
                            .status(StatusCode::OK)
                            .header(header::SET_COOKIE, "osl_session=rotated_slow; Path=/")
                            .header(header::CONTENT_TYPE, "text/plain")
                            .body(Body::from_stream(stream))
                            .unwrap()
                    }
                }),
            )
            .route(
                "/api/me",
                axum::routing::get(move || {
                    let me_calls_srv = Arc::clone(&me_calls_srv);
                    let me_done_srv = Arc::clone(&me_done_srv);
                    async move {
                        me_calls_srv.fetch_add(1, Ordering::SeqCst);
                        me_done_srv.notify_waiters();
                        axum::response::Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(
                                r#"{"user":{"id":42,"osu_id":42,"username":"rot","avatar":null,"role":"user","status":"active"}}"#,
                            ))
                            .unwrap()
                    }
                }),
            );
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        let upstream_task = tokio::spawn(async move {
            axum::serve(upstream_listener, upstream_app).await.unwrap();
        });

        let temp = tempfile::tempdir().unwrap();
        let origin_url = reqwest::Url::parse(&format!("http://{}", upstream_addr)).unwrap();
        let auth = AuthManager::new(temp.path().to_path_buf(), origin_url).unwrap();
        auth.absorb_set_cookies(["osl_session=initial_slow; Path=/"])
            .unwrap();
        let cache = Arc::new(LocalSoundCache::load(
            temp.path().join("cache.json"),
            temp.path().join("hs"),
        ));
        let server = start_local_server(
            0,
            temp.path().to_path_buf(),
            temp.path().join("MidiTimbres"),
            temp.path().join("hs"),
            auth.clone(),
            String::new(),
            String::new(),
            String::new(),
            cache,
            Arc::new(|_| None),
            Arc::new(|| {}),
        )
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let resp = client
            .get(format!("{}/api/rotate-slow", server.origin()))
            .header("Origin", server.origin())
            .header(
                "Cookie",
                format!("hsb_local_token={}", server.session_token),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let text = resp.text().await.unwrap();
        assert_eq!(text, "chunk1-chunk2(me=0)");

        // After the response completes, background /api/me refresh must run and populate user.
        if me_calls.load(Ordering::SeqCst) == 0 {
            tokio::time::timeout(Duration::from_secs(2), me_done.notified())
                .await
                .expect("deferred /api/me refresh should run after response completes");
        }
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        while auth.snapshot().user.is_none() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(
            auth.snapshot()
                .user
                .as_ref()
                .and_then(|u| u.get("id"))
                .and_then(|v| v.as_i64()),
            Some(42)
        );
        upstream_task.abort();
    }

    #[tokio::test]
    async fn real_logout_during_delayed_body_still_aborts_response_with_401() {
        use tokio::sync::oneshot;
        let (chunk1_tx, chunk1_rx) = oneshot::channel();
        let (release_tx, release_rx) = oneshot::channel();
        let gate = Arc::new(tokio::sync::Mutex::new(Some((chunk1_tx, release_rx))));
        let upstream_app = Router::new().route(
            "/api/slow-secret",
            axum::routing::get(move || {
                let gate = Arc::clone(&gate);
                async move {
                    let pair = gate.lock().await.take();
                    let stream = futures_util::stream::unfold(
                        (0u8, pair),
                        move |(step, mut pair)| async move {
                            match step {
                                0 => Some((
                                    Ok::<Bytes, std::io::Error>(Bytes::from_static(b"part1")),
                                    (1, pair),
                                )),
                                1 => {
                                    if let Some((tx, rx)) = pair.take() {
                                        let _ = tx.send(());
                                        let _ = rx.await;
                                    }
                                    Some((
                                        Ok::<Bytes, std::io::Error>(Bytes::from_static(b"part2")),
                                        (2, None),
                                    ))
                                }
                                _ => None,
                            }
                        },
                    );
                    axum::response::Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "text/plain")
                        .body(Body::from_stream(stream))
                        .unwrap()
                }
            }),
        );
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream_listener.local_addr().unwrap();
        let upstream_task = tokio::spawn(async move {
            axum::serve(upstream_listener, upstream_app).await.unwrap();
        });

        let temp = tempfile::tempdir().unwrap();
        let origin_url = reqwest::Url::parse(&format!("http://{}", upstream_addr)).unwrap();
        let auth = AuthManager::new(temp.path().to_path_buf(), origin_url).unwrap();
        auth.absorb_set_cookies(["osl_session=active_sess; Path=/"])
            .unwrap();
        let initial_gen = auth.generation();
        let cache = Arc::new(LocalSoundCache::load(
            temp.path().join("cache.json"),
            temp.path().join("hs"),
        ));
        let server = start_local_server(
            0,
            temp.path().to_path_buf(),
            temp.path().join("MidiTimbres"),
            temp.path().join("hs"),
            auth.clone(),
            String::new(),
            String::new(),
            String::new(),
            cache,
            Arc::new(|_| None),
            Arc::new(|| {}),
        )
        .await
        .unwrap();

        let client = reqwest::Client::new();
        let url = format!("{}/api/slow-secret", server.origin());
        let origin = server.origin();
        let cookie = format!("hsb_local_token={}", server.session_token);
        let req_task = tokio::spawn(async move {
            client
                .get(url)
                .header("Origin", origin)
                .header("Cookie", cookie)
                .send()
                .await
                .unwrap()
        });
        tokio::time::timeout(Duration::from_secs(2), chunk1_rx)
            .await
            .unwrap()
            .unwrap();
        assert!(auth.clear_if_current(initial_gen).unwrap().is_some());
        let _ = release_tx.send(());
        let resp = req_task.await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        upstream_task.abort();
    }

    #[tokio::test]
    async fn head_and_non_document_requests_do_not_trigger_document_lookup_side_effects() {
        let temp = tempfile::tempdir().unwrap();
        let origin_url = reqwest::Url::parse("https://hitsoundbox.com").unwrap();
        let auth = AuthManager::new(temp.path().to_path_buf(), origin_url).unwrap();
        let cache = Arc::new(LocalSoundCache::load(
            temp.path().join("cache.json"),
            temp.path().join("hs"),
        ));
        let doc_hits = Arc::new(AtomicU64::new(0));
        let asset_hits = Arc::new(AtomicU64::new(0));
        let doc_hits_cb = Arc::clone(&doc_hits);
        let asset_hits_cb = Arc::clone(&asset_hits);
        let server = start_local_server(
            0,
            temp.path().to_path_buf(),
            temp.path().join("MidiTimbres"),
            temp.path().join("hs"),
            auth,
            String::new(),
            String::new(),
            String::new(),
            cache,
            Arc::new(move |rel| {
                if rel == "index.html" {
                    asset_hits_cb.fetch_add(1, Ordering::SeqCst);
                    return Some((
                        b"<html><head></head><body>asset</body></html>".to_vec(),
                        "text/html; charset=utf-8".into(),
                    ));
                }
                None
            }),
            Arc::new(|| {}),
        )
        .await
        .unwrap();
        server.set_document_lookup(Arc::new(move |_rel| {
            doc_hits_cb.fetch_add(1, Ordering::SeqCst);
            Some((
                b"<html><head></head><body>doc</body></html>".to_vec(),
                "text/html; charset=utf-8".into(),
            ))
        }));

        let client = reqwest::Client::new();
        let url = format!("{}/", server.origin());

        let head_resp = client.head(&url).send().await.unwrap();
        assert_eq!(head_resp.status(), StatusCode::OK);
        assert_eq!(doc_hits.load(Ordering::SeqCst), 0);
        assert_eq!(asset_hits.load(Ordering::SeqCst), 1);

        let fetch_resp = client
            .get(&url)
            .header("Sec-Fetch-Dest", "empty")
            .send()
            .await
            .unwrap();
        assert_eq!(fetch_resp.status(), StatusCode::OK);
        assert_eq!(doc_hits.load(Ordering::SeqCst), 0);
        assert_eq!(asset_hits.load(Ordering::SeqCst), 2);

        let nav_resp = client
            .get(&url)
            .header("Sec-Fetch-Dest", "document")
            .send()
            .await
            .unwrap();
        assert_eq!(nav_resp.status(), StatusCode::OK);
        assert_eq!(
            nav_resp.text().await.unwrap(),
            "<html><head></head><body>doc</body></html>"
        );
        assert_eq!(doc_hits.load(Ordering::SeqCst), 1);
    }
}
