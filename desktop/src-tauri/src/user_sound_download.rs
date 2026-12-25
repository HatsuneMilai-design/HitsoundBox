use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::net_proxy::ProxyAwareClientPool;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

const MAX_SOUND_BYTES: u64 = 64 * 1024 * 1024;
const DOWNLOAD_CONCURRENCY: usize = 6;
const MAX_RETRIES: usize = 2;
const PROGRESS_THROTTLE: Duration = Duration::from_millis(100);
pub const BYPASS_LOCAL_SOUND_HEADER: &str = "x-hsb-bypass-local-sound";
pub const EXPECTED_SESSION_HEADER: &str = "x-hsb-local-session-generation";

#[derive(Clone)]
pub(crate) struct DownloadSession {
    token: String,
    pub(crate) auth: Arc<crate::auth::AuthManager>,
    pub(crate) generation: u64,
}

impl DownloadSession {
    pub(crate) fn capture(token: String, auth: Arc<crate::auth::AuthManager>) -> Self {
        let generation = auth.generation();
        Self {
            token,
            auth,
            generation,
        }
    }
    fn current(&self) -> bool {
        self.auth.generation() == self.generation
    }
}

static PART_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSoundDownloadItem {
    pub url: String,
    pub relative_path: String,
    pub size: u64,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub visibility: Option<String>,
    #[serde(default)]
    pub owner_id: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSoundDownloadProgressEvent {
    pub download_id: String,
    pub total: usize,
    pub completed: usize,
    pub downloaded: usize,
    pub skipped: usize,
    pub failed: usize,
    pub current_path: String,
    pub bytes_downloaded: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSoundFailedItem {
    pub relative_path: String,
    pub error: String,
}

/// URL, relative path, byte length, visibility, owner ID and digest.
pub type IndexedSound = (
    String,
    String,
    u64,
    Option<String>,
    Option<i64>,
    Option<String>,
);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSoundDownloadResult {
    pub folder_path: String,
    pub total: usize,
    pub downloaded: usize,
    pub skipped: usize,
    pub failed: usize,
    pub cancelled: bool,
    pub failed_items: Vec<UserSoundFailedItem>,
    #[serde(skip)]
    pub indexed_items: Vec<IndexedSound>,
}

pub struct UserSoundDownloadManager {
    active: Mutex<HashMap<String, Arc<CancellationToken>>>,
    client: ProxyAwareClientPool,
    pre_cancelled: Mutex<HashSet<String>>,
}

impl Default for UserSoundDownloadManager {
    fn default() -> Self {
        Self::new()
    }
}

impl UserSoundDownloadManager {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(HashMap::new()),
            client: ProxyAwareClientPool::new(Arc::new(|builder| {
                builder
                    .redirect(reqwest::redirect::Policy::none())
                    .connect_timeout(Duration::from_secs(15))
                    .timeout(Duration::from_secs(60))
            })),
            pre_cancelled: Mutex::new(HashSet::new()),
        }
    }

    pub fn client(&self) -> ProxyAwareClientPool {
        self.client.clone()
    }

    pub fn register(&self, download_id: &str) -> Result<Arc<CancellationToken>, String> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| "下载任务锁异常".to_string())?;
        if guard.contains_key(download_id) {
            return Err("已有相同标识的下载任务正在进行".to_string());
        }
        let pre_cancelled = self
            .pre_cancelled
            .lock()
            .map_err(|_| "下载预取消记录锁异常".to_string())?
            .remove(download_id);
        let flag = Arc::new(CancellationToken::new());
        if pre_cancelled {
            flag.cancel();
        }
        guard.insert(download_id.to_string(), Arc::clone(&flag));
        Ok(flag)
    }

    pub fn cancel(&self, download_id: &str) {
        if let Ok(guard) = self.active.lock() {
            if let Some(flag) = guard.get(download_id) {
                flag.cancel();
            } else if let Ok(mut pending) = self.pre_cancelled.lock() {
                if pending.len() < 128 {
                    pending.insert(download_id.to_string());
                }
            }
        }
    }

    pub fn finish(&self, download_id: &str, token: &Arc<CancellationToken>) {
        if let Ok(mut guard) = self.active.lock() {
            if guard
                .get(download_id)
                .is_some_and(|existing| Arc::ptr_eq(existing, token))
            {
                guard.remove(download_id);
            }
        }
    }
}

pub fn resolve_hitsound_root() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法获取程序路径：{e}"))?;
    let parent = exe
        .parent()
        .ok_or_else(|| "无法解析程序根目录".to_string())?;
    Ok(parent.join("Hitsound"))
}

fn is_dir_writable_or_creatable(dir: &Path) -> bool {
    let probe_dir = if dir.is_dir() {
        dir
    } else {
        match dir.parent() {
            Some(p) if p.is_dir() => p,
            _ => return false,
        }
    };
    let probe_name = format!(".hsb-write-probe-{}", std::process::id());
    let probe = probe_dir.join(probe_name);
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

pub fn resolve_hitsound_root_for(data_root: &Path, prefer_data_root: bool) -> PathBuf {
    let fallback = data_root.join("Hitsound");
    if prefer_data_root {
        return fallback;
    }
    match resolve_hitsound_root() {
        Ok(exe_hitsound) if is_dir_writable_or_creatable(&exe_hitsound) => exe_hitsound,
        _ => fallback,
    }
}

fn is_windows_reserved_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or(segment).trim_end();
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn sanitize_path_segment(raw: &str, fallback: &str) -> String {
    let mut cleaned: String = raw
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
                || (ch as u32) < 0x20
                || ch == '\x7f'
            {
                '_'
            } else {
                ch
            }
        })
        .collect();
    cleaned = cleaned.trim().trim_end_matches('.').trim().to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        cleaned = fallback.to_string();
    }
    if is_windows_reserved_name(&cleaned) {
        cleaned = format!("_{cleaned}");
    }
    cleaned
}

fn is_allowed_sound_extension(filename: &str) -> bool {
    let Some(ext) = Path::new(filename).extension().and_then(|s| s.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "wav" | "ogg" | "mp3" | "flac"
    )
}

fn is_reparse_point(path: &Path) -> bool {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return false,
        Err(_) => return true,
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

pub fn sanitize_relative_path_under_user(
    safe_user: &str,
    relative_path: &str,
) -> Result<String, String> {
    if relative_path.is_empty()
        || relative_path.contains('\0')
        || relative_path.contains('\\')
        || relative_path.starts_with('/')
    {
        return Err("无效的相对路径".to_string());
    }
    let bytes = relative_path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err("不允许包含盘符的路径".to_string());
    }
    let parts: Vec<&str> = relative_path.split('/').collect();
    if parts.is_empty()
        || parts
            .iter()
            .any(|p| p.is_empty() || *p == "." || *p == "..")
    {
        return Err("路径包含非法段".to_string());
    }
    let mut out_parts = Vec::with_capacity(parts.len() + 1);
    out_parts.push(safe_user.to_string());
    for (idx, part) in parts.iter().enumerate() {
        let fallback = if idx + 1 == parts.len() {
            "sound"
        } else {
            "folder"
        };
        out_parts.push(sanitize_path_segment(part, fallback));
    }
    Ok(out_parts.join("/"))
}

pub fn validate_and_resolve_dest(user_root: &Path, relative_path: &str) -> Result<PathBuf, String> {
    if relative_path.is_empty()
        || relative_path.contains('\0')
        || relative_path.contains('\\')
        || relative_path.starts_with('/')
    {
        return Err("无效的相对路径".to_string());
    }
    let bytes = relative_path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err("不允许包含盘符的路径".to_string());
    }
    let parts: Vec<&str> = relative_path.split('/').collect();
    if parts.is_empty()
        || parts
            .iter()
            .any(|p| p.is_empty() || *p == "." || *p == "..")
    {
        return Err("路径包含非法段".to_string());
    }
    let mut current = user_root.to_path_buf();
    if is_reparse_point(&current) {
        return Err("目标目录包含符号链接，已拒绝写入".to_string());
    }
    for (idx, part) in parts.iter().enumerate() {
        let fallback = if idx + 1 == parts.len() {
            "sound"
        } else {
            "folder"
        };
        let sanitized = sanitize_path_segment(part, fallback);
        if idx + 1 == parts.len() && !is_allowed_sound_extension(&sanitized) {
            return Err("仅允许下载受支持的音频格式（.wav / .ogg / .mp3 / .flac）".to_string());
        }
        current.push(sanitized);
        if is_reparse_point(&current) {
            return Err("目标路径包含符号链接，已拒绝写入".to_string());
        }
    }
    Ok(current)
}

pub fn validate_local_sound_url(url: &str) -> Result<&str, String> {
    if url.is_empty()
        || url.contains('\0')
        || url.contains('\\')
        || url.contains("://")
        || url.chars().any(|c| (c as u32) < 0x20 || c == '\x7f')
    {
        return Err("无效的音效地址".to_string());
    }
    let allowed = url.starts_with("/community/")
        || url.starts_with("/sounds/")
        || url.starts_with("/sounds-extra/")
        || url.starts_with("/samples/official/v2/")
        || url.starts_with("/samples/drums/")
        || url.starts_with("/samples/instruments/");
    if !allowed {
        return Err("不允许的音效来源路径".to_string());
    }
    let path_only = url.split('?').next().unwrap_or(url);
    let decoded = percent_encoding::percent_decode_str(path_only).decode_utf8_lossy();
    if decoded.contains('\\') || decoded.contains("://") || decoded.chars().any(|c| c.is_control())
    {
        return Err("音效地址包含反斜杠、协议标记或控制字符".to_string());
    }
    if decoded.split('/').any(|seg| seg == "." || seg == "..") {
        return Err("音效地址包含非法路径段".to_string());
    }
    Ok(url)
}

fn atomic_replace_file(src: &Path, dst: &Path) -> Result<(), String> {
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
            return Ok(());
        }
        let err = std::io::Error::last_os_error();
        let _ = fs::remove_file(src);
        Err(format!("写入文件失败：{err}"))
    }
    #[cfg(not(windows))]
    {
        fs::rename(src, dst).map_err(|e| {
            let _ = fs::remove_file(src);
            format!("写入文件失败：{e}")
        })
    }
}

fn verify_parent(user_root: &Path, dest: &Path) -> Result<(), String> {
    if is_reparse_point(user_root) {
        return Err("用户音效根目录不能是符号链接或重解析点".into());
    }
    let root = fs::canonicalize(user_root).map_err(|e| format!("解析用户音效根目录失败：{e}"))?;
    let parent = dest.parent().ok_or("下载目标缺少父目录")?;
    let relative = parent
        .strip_prefix(user_root)
        .map_err(|_| "下载目标超出用户音效目录")?;
    let mut current = user_root.to_path_buf();
    for part in relative.components() {
        current.push(part);
        if is_reparse_point(&current) {
            return Err("下载路径不能经过符号链接或重解析点".into());
        }
        fs::create_dir(&current)
            .or_else(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    Ok(())
                } else {
                    Err(e)
                }
            })
            .map_err(|e| format!("创建音效目录失败：{e}"))?;
        if is_reparse_point(&current) {
            return Err("下载路径不能经过符号链接或重解析点".into());
        }
    }
    let canonical = fs::canonicalize(parent).map_err(|e| format!("解析下载目标目录失败：{e}"))?;
    if !canonical.starts_with(&root) || is_reparse_point(dest) {
        return Err("下载目标超出用户音效目录或指向重解析点".into());
    }
    Ok(())
}

fn create_verified_parent_and_tmp(
    user_root: &Path,
    dest: &Path,
) -> Result<(PathBuf, fs::File), String> {
    verify_parent(user_root, dest)?;
    let parent = dest.parent().ok_or("下载目标缺少父目录")?;
    let seq = PART_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".hsb-part.{}.{seq}", std::process::id()));
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| format!("创建下载临时文件失败：{e}"))?;
    Ok((tmp, file))
}

enum ItemOutcome {
    Downloaded(u64),
    Skipped(u64),
    Cancelled,
}

async fn download_one_item(
    client: &ProxyAwareClientPool,
    server_port: u16,
    session: &DownloadSession,
    user_root: &Path,
    item: &UserSoundDownloadItem,
    cancel: &CancellationToken,
) -> Result<ItemOutcome, String> {
    if cancel.is_cancelled() {
        return Ok(ItemOutcome::Cancelled);
    }
    let url_path = validate_local_sound_url(&item.url)?;
    let dest = validate_and_resolve_dest(user_root, &item.relative_path)?;

    let digest = item.sha256.as_deref().filter(|s| !s.is_empty());
    if digest.is_some_and(|s| s.len() != 64 || !s.bytes().all(|c| c.is_ascii_hexdigit())) {
        return Err("音效清单的 SHA-256 格式无效，请刷新后重试".into());
    }
    if let Some(expected) = digest {
        if dest.is_file() && !is_reparse_point(&dest) {
            let path = dest.clone();
            let size = item.size;
            let actual = tokio::task::spawn_blocking(move || -> Option<(u64, String)> {
                use std::io::Read;
                let file = fs::File::open(path).ok()?;
                let len = file.metadata().ok()?.len();
                if len > MAX_SOUND_BYTES || (size != 0 && len != size) {
                    return None;
                }
                let mut hasher = Sha256::new();
                let n = std::io::copy(&mut file.take(MAX_SOUND_BYTES + 1), &mut hasher).ok()?;
                (n == len).then(|| (n, format!("{:x}", hasher.finalize())))
            })
            .await
            .map_err(|e| e.to_string())?;
            if let Some((len, _)) = actual.filter(|(_, hash)| hash.eq_ignore_ascii_case(expected)) {
                return Ok(ItemOutcome::Skipped(len));
            }
        }
    }

    let full_url = format!("http://127.0.0.1:{server_port}{url_path}");
    let mut last_err = String::new();

    for attempt in 0..=MAX_RETRIES {
        if !session.current() {
            return Err("账号状态已变更".into());
        }
        if cancel.is_cancelled() {
            return Ok(ItemOutcome::Cancelled);
        }
        if attempt > 0 {
            let delay_ms = if attempt == 1 { 300 } else { 800 };
            tokio::select! {
                _ = cancel.cancelled() => return Ok(ItemOutcome::Cancelled),
                _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
            }
        }

        let send = client.send(|c| {
            c.get(&full_url)
                .header(
                    reqwest::header::COOKIE,
                    format!("hsb_local_token={}", session.token),
                )
                .header(BYPASS_LOCAL_SOUND_HEADER, "1")
                .header(EXPECTED_SESSION_HEADER, session.generation.to_string())
        });
        let mut resp = match tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(ItemOutcome::Cancelled),
            result = send => result,
        } {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("网络错误：{e}");
                continue;
            }
        };

        let status = resp.status();
        if status.is_redirection() {
            return Err(format!(
                "拒绝不安全的下载重定向（HTTP {}）",
                status.as_u16()
            ));
        }
        if status != reqwest::StatusCode::OK {
            last_err = format!("HTTP {}", status.as_u16());
            if status.as_u16() == 429 || status.is_server_error() {
                continue;
            }
            return Err(last_err);
        }
        let multipart_range = resp
            .headers()
            .get_all(reqwest::header::CONTENT_TYPE)
            .iter()
            .any(|value| {
                value
                    .to_str()
                    .ok()
                    .and_then(|s| s.split(';').next())
                    .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("multipart/byteranges"))
            });
        if multipart_range || resp.headers().contains_key(reqwest::header::CONTENT_RANGE) {
            return Err("音效下载不接受分段响应".into());
        }

        if let Some(len) = resp.content_length() {
            if len > MAX_SOUND_BYTES {
                return Err("单个音效文件超过 64MB 上限".to_string());
            }
        }

        let root_clone = user_root.to_path_buf();
        let dest_clone = dest.clone();
        let (tmp, file) = tokio::task::spawn_blocking(move || {
            create_verified_parent_and_tmp(&root_clone, &dest_clone)
        })
        .await
        .map_err(|e| format!("准备下载临时文件失败：{e}"))??;
        let mut file = tokio::fs::File::from_std(file);
        let mut bytes_len = 0u64;
        let mut hasher = digest.map(|_| Sha256::new());
        let stream_result: Result<bool, String> = async {
            loop {
                match tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return Ok(false),
                    chunk = resp.chunk() => chunk,
                } {
                    Ok(Some(chunk)) => {
                        bytes_len = bytes_len.saturating_add(chunk.len() as u64);
                        if bytes_len > MAX_SOUND_BYTES {
                            return Err("单个音效文件超过 64 MiB 上限".into());
                        }
                        if let Some(ref mut h) = hasher {
                            h.update(&chunk);
                        }
                        file.write_all(&chunk)
                            .await
                            .map_err(|e| format!("写入下载临时文件失败：{e}"))?;
                    }
                    Ok(None) => break,
                    Err(e) => return Err(format!("读取下载响应失败：{e}")),
                }
            }
            if bytes_len == 0 || (item.size > 0 && bytes_len != item.size) {
                return Err("音效下载内容为空或与清单大小不符，请刷新后重试".into());
            }
            if let (Some(expected), Some(hash)) = (digest, hasher) {
                if !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(expected) {
                    return Err("下载内容与音效清单的 SHA-256 不符，请刷新后重试".into());
                }
            }
            file.flush()
                .await
                .map_err(|e| format!("刷新下载临时文件失败：{e}"))?;
            Ok(!cancel.is_cancelled())
        }
        .await;
        drop(file);
        match stream_result {
            Ok(true) => {}
            Ok(false) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Ok(ItemOutcome::Cancelled);
            }
            Err(e) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err(e);
            }
        }
        let root_clone = user_root.to_path_buf();
        let dest_clone = dest.clone();
        let tmp_clone = tmp.clone();
        let session = session.clone();
        let commit_token = cancel.clone();
        let result = tokio::task::spawn_blocking(move || {
            verify_parent(&root_clone, &dest_clone)?;
            if is_reparse_point(&tmp_clone) {
                return Err("拒绝提交指向符号链接的下载文件".into());
            }
            let root = fs::canonicalize(&root_clone).map_err(|e| e.to_string())?;
            let tmp_canon = fs::canonicalize(&tmp_clone).map_err(|e| e.to_string())?;
            if !tmp_canon.starts_with(root) {
                return Err("下载临时文件超出目标目录，已取消写入".into());
            }
            session.auth.while_current(session.generation, || {
                if commit_token.is_cancelled() {
                    return Ok(false);
                }
                atomic_replace_file(&tmp_clone, &dest_clone).map(|_| true)
            })?
        })
        .await
        .map_err(|e| format!("提交下载文件失败：{e}"));
        match result {
            Ok(Ok(true)) => {}
            Ok(Ok(false)) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Ok(ItemOutcome::Cancelled);
            }
            Ok(Err(e)) | Err(e) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err(e);
            }
        }
        return Ok(ItemOutcome::Downloaded(bytes_len));
    }

    Err(if last_err.is_empty() {
        "下载失败".to_string()
    } else {
        last_err
    })
}

fn fold_collision_key(value: &str) -> String {
    crate::beatmap_index::casefold::normalize_nfc(value)
        .to_uppercase()
        .to_lowercase()
}

pub(crate) struct DownloadTransport {
    pub client: ProxyAwareClientPool,
    pub server_port: u16,
    pub session: DownloadSession,
}

pub(crate) async fn download_user_sounds<F>(
    DownloadTransport {
        client,
        server_port,
        session,
    }: DownloadTransport,
    hitsound_root: &Path,
    username: &str,
    download_id: String,
    items: Vec<UserSoundDownloadItem>,
    cancel: Arc<CancellationToken>,
    mut on_progress: F,
) -> Result<UserSoundDownloadResult, String>
where
    F: FnMut(UserSoundDownloadProgressEvent),
{
    let safe_user = sanitize_path_segment(username, "user");
    let mut destinations = HashSet::with_capacity(items.len());
    for item in &items {
        // Invalid paths still go through per-item reporting and cannot reach the commit.
        if let Ok(path) = sanitize_relative_path_under_user(&safe_user, &item.relative_path) {
            if !destinations.insert(fold_collision_key(&path)) {
                return Err(format!("音效下载目标路径冲突：{path}"));
            }
        }
    }
    if is_reparse_point(hitsound_root) {
        return Err("Hitsound 目录为符号链接，已拒绝写入".to_string());
    }
    let user_root = hitsound_root.join(&safe_user);
    if is_reparse_point(&user_root) {
        return Err("目标用户目录为符号链接，已拒绝写入".to_string());
    }
    fs::create_dir_all(&user_root).map_err(|e| format!("创建用户目录失败：{e}"))?;
    let folder_path = fs::canonicalize(&user_root)
        .unwrap_or_else(|_| user_root.clone())
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/");

    let total = items.len();
    let mut join_set = JoinSet::new();
    let user_root = Arc::new(user_root);

    let mut items = items.into_iter();

    let mut completed = 0usize;
    let mut downloaded = 0usize;
    let mut skipped = 0usize;
    let mut failed = 0usize;
    let mut bytes_downloaded = 0u64;
    let mut failed_items = Vec::new();
    let mut indexed_items = Vec::new();
    let mut last_emit = Instant::now() - PROGRESS_THROTTLE;

    loop {
        if !session.current() {
            cancel.cancel();
        }
        while join_set.len() < DOWNLOAD_CONCURRENCY && !cancel.is_cancelled() {
            let Some(item) = items.next() else {
                break;
            };
            let client = client.clone();
            let user_root = Arc::clone(&user_root);
            let session = session.clone();
            let cancel = Arc::clone(&cancel);
            join_set.spawn(async move {
                let res =
                    download_one_item(&client, server_port, &session, &user_root, &item, &cancel)
                        .await;
                (
                    item.url,
                    item.relative_path,
                    item.visibility,
                    item.owner_id,
                    item.sha256,
                    res,
                )
            });
        }
        let Some(res) = join_set.join_next().await else {
            break;
        };
        match res {
            Ok((url, rel_path, visibility, owner_id, digest, Ok(ItemOutcome::Downloaded(len)))) => {
                completed += 1;
                downloaded += 1;
                bytes_downloaded = bytes_downloaded.saturating_add(len);
                indexed_items.push((url, rel_path.clone(), len, visibility, owner_id, digest));
                if completed == total || last_emit.elapsed() >= PROGRESS_THROTTLE {
                    last_emit = Instant::now();
                    on_progress(UserSoundDownloadProgressEvent {
                        download_id: download_id.clone(),
                        total,
                        completed,
                        downloaded,
                        skipped,
                        failed,
                        current_path: rel_path,
                        bytes_downloaded,
                    });
                }
            }
            Ok((url, rel_path, visibility, owner_id, digest, Ok(ItemOutcome::Skipped(len)))) => {
                completed += 1;
                skipped += 1;
                indexed_items.push((url, rel_path.clone(), len, visibility, owner_id, digest));
                if completed == total || last_emit.elapsed() >= PROGRESS_THROTTLE {
                    last_emit = Instant::now();
                    on_progress(UserSoundDownloadProgressEvent {
                        download_id: download_id.clone(),
                        total,
                        completed,
                        downloaded,
                        skipped,
                        failed,
                        current_path: rel_path,
                        bytes_downloaded,
                    });
                }
            }
            Ok((_, _, _, _, _, Ok(ItemOutcome::Cancelled))) => {}
            Ok((_, rel_path, _, _, _, Err(err))) => {
                completed += 1;
                failed += 1;
                failed_items.push(UserSoundFailedItem {
                    relative_path: rel_path.clone(),
                    error: err,
                });
                if completed == total || last_emit.elapsed() >= PROGRESS_THROTTLE {
                    last_emit = Instant::now();
                    on_progress(UserSoundDownloadProgressEvent {
                        download_id: download_id.clone(),
                        total,
                        completed,
                        downloaded,
                        skipped,
                        failed,
                        current_path: rel_path,
                        bytes_downloaded,
                    });
                }
            }
            Err(join_err) => {
                completed += 1;
                failed += 1;
                failed_items.push(UserSoundFailedItem {
                    relative_path: String::new(),
                    error: format!("任务异常：{join_err}"),
                });
            }
        }
    }

    let cancelled = cancel.is_cancelled();
    Ok(UserSoundDownloadResult {
        folder_path,
        total,
        downloaded,
        skipped,
        failed,
        cancelled,
        failed_items,
        indexed_items,
    })
}

#[cfg(test)]
mod tests {
    fn test_session(token: &str) -> DownloadSession {
        let temp = tempfile::tempdir().unwrap();
        let auth = crate::auth::AuthManager::new(
            temp.path().into(),
            url::Url::parse("https://example.com").unwrap(),
        )
        .unwrap();
        DownloadSession::capture(token.into(), auth)
    }
    use super::*;
    use axum::{routing::get, Router};
    use tokio::net::TcpListener;

    #[test]
    fn sanitizes_windows_segments_and_reserved_names() {
        assert_eq!(sanitize_path_segment("CON", "u"), "_CON");
        assert_eq!(sanitize_path_segment("nul.wav", "u"), "_nul.wav");
        assert_eq!(
            sanitize_path_segment("a<b>c:d/e\\f|g?h*i", "u"),
            "a_b_c_d_e_f_g_h_i"
        );
        assert_eq!(sanitize_path_segment("  foo..  ", "u"), "foo");
        assert_eq!(sanitize_path_segment("...", "fallback"), "fallback");
        assert_eq!(sanitize_path_segment("测试玩家", "u"), "测试玩家");
    }

    #[test]
    fn allows_builtin_drum_and_instrument_urls_only_under_their_sample_roots() {
        for root in ["drums", "instruments"] {
            let url = format!("/samples/{root}/kit/a%20b.wav?v=2");
            assert_eq!(validate_local_sound_url(&url).unwrap(), url);
            for suffix in ["../x", "%2e%2e%2fx", "%5cx", "%00.wav", "a\\b"] {
                let path = format!("/samples/{root}/{suffix}");
                assert!(validate_local_sound_url(&path).is_err(), "{path}");
            }
            assert!(validate_local_sound_url(&format!("/samples/{root}-extra/a.wav")).is_err());
        }
    }

    #[test]
    fn validates_local_sound_urls_and_rejects_ssrf_or_traversal() {
        assert!(validate_local_sound_url("/community/12/normal/hitnormal.wav").is_ok());
        assert!(validate_local_sound_url("/sounds/taiko.wav").is_ok());
        assert!(validate_local_sound_url("/sounds-extra/x.wav").is_ok());
        assert!(validate_local_sound_url("/samples/official/v2/normal/hitnormal.wav").is_ok());

        assert!(validate_local_sound_url("https://evil.com/a.wav").is_err());
        assert!(validate_local_sound_url("/api/me").is_err());
        assert!(validate_local_sound_url("/community/../secret").is_err());
        for path in [
            "/community/1/%2e%2e/a.wav",
            "/community/1/%5cfile.wav",
            "/community/1/%00.wav",
            "/community/1/http%3a%2f%2fx",
        ] {
            assert!(validate_local_sound_url(path).is_err(), "{path}");
        }
        assert!(validate_local_sound_url("/community/12\\evil.wav").is_err());
    }

    #[test]
    fn pre_cancel_is_consumed_and_bounded() {
        let mgr = UserSoundDownloadManager::new();
        mgr.cancel("early");
        let flag = mgr.register("early").unwrap();
        assert!(flag.is_cancelled());
        mgr.finish("early", &flag);
        assert!(!mgr.register("early").unwrap().is_cancelled());
        for i in 0..200 {
            mgr.cancel(&format!("id-{i}"));
        }
        assert_eq!(mgr.pre_cancelled.lock().unwrap().len(), 128);
    }

    #[test]
    fn validates_relative_dest_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("UserA");
        fs::create_dir_all(&root).unwrap();

        let ok = validate_and_resolve_dest(&root, "MyPack/Normal/hitnormal.wav").unwrap();
        assert_eq!(ok, root.join("MyPack").join("Normal").join("hitnormal.wav"));

        assert!(validate_and_resolve_dest(&root, "../escape.wav").is_err());
        assert!(validate_and_resolve_dest(&root, "C:evil.wav").is_err());
        assert!(validate_and_resolve_dest(&root, "/abs.wav").is_err());
        assert!(validate_and_resolve_dest(&root, "").is_err());
    }

    #[tokio::test]
    async fn batch4_invalid_full_responses_preserve_destination_and_remove_tmp() {
        for (status, body, size, header) in [
            (206, "data", 4, None),
            (204, "", 0, None),
            (200, "data", 0, Some(("content-range", "bytes 0-3/8"))),
            (
                200,
                "part",
                0,
                Some(("content-type", "Multipart/ByteRanges; boundary=a")),
            ),
            (200, "", 0, None),
            (200, "short", 6, None),
            (200, "long", 3, None),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let dest = tmp.path().join("a.wav");
            fs::write(&dest, b"old").unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let app = Router::new().route(
                "/community/1/a.wav",
                get(move || async move {
                    let mut response = axum::http::Response::builder().status(status);
                    if let Some((name, value)) = header {
                        response = response.header(name, value);
                    }
                    response.body(axum::body::Body::from(body)).unwrap()
                }),
            );
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let item = UserSoundDownloadItem {
                url: "/community/1/a.wav".into(),
                relative_path: "a.wav".into(),
                size,
                sha256: None,
                visibility: None,
                owner_id: None,
            };
            let result = download_one_item(
                &UserSoundDownloadManager::new().client(),
                port,
                &test_session("test-token"),
                tmp.path(),
                &item,
                &CancellationToken::new(),
            )
            .await;
            server.abort();
            assert!(result.is_err(), "accepted {status} {body:?} size={size}");
            assert_eq!(fs::read(dest).unwrap(), b"old");
            assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
        }
    }

    #[test]
    fn collision_keys_match_archive_planning() {
        assert_eq!(
            fold_collision_key("kit/ß.wav"),
            fold_collision_key("kit/ss.wav")
        );
        assert_eq!(
            fold_collision_key("kit/Café.wav"),
            fold_collision_key("kit/Cafe\u{301}.wav")
        );
    }

    #[tokio::test]
    async fn unicode_collisions_are_rejected_before_download_but_suffixes_are_safe() {
        let tmp = tempfile::tempdir().unwrap();
        let app = Router::new().route("/community/1/a.wav", get(|| async { "audio" }));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let batch = |paths: [&str; 2]| {
            let items = paths.map(|path| UserSoundDownloadItem {
                url: "/community/1/a.wav".into(),
                relative_path: path.into(),
                size: 5,
                sha256: None,
                visibility: None,
                owner_id: None,
            });
            download_user_sounds(
                DownloadTransport {
                    client: UserSoundDownloadManager::new().client(),
                    server_port: port,
                    session: test_session("test-token"),
                },
                tmp.path(),
                "user",
                "unicode".into(),
                items.into(),
                Arc::new(CancellationToken::new()),
                |_| {},
            )
        };
        for paths in [
            ["kit/ß.wav", "kit/ss.wav"],
            ["kit/Café.wav", "kit/Cafe\u{301}.wav"],
        ] {
            assert!(matches!(batch(paths).await, Err(e) if e.contains("冲突")));
            assert!(!tmp.path().join("user").exists());
        }
        let result = batch(["kit/ß.wav", "kit/ss (2).wav"]).await.unwrap();
        assert_eq!(result.downloaded, 2);
        server.abort();
    }

    #[tokio::test]
    async fn batch4_rejects_collisions_before_any_worker_runs() {
        let tmp = tempfile::tempdir().unwrap();
        let items = ["Pack?/CON .wav", "pack_/_con .WAV"].map(|relative| UserSoundDownloadItem {
            url: "/community/1/a.wav".into(),
            relative_path: relative.into(),
            size: 0,
            sha256: None,
            visibility: None,
            owner_id: None,
        });
        let result = download_user_sounds(
            DownloadTransport {
                client: UserSoundDownloadManager::new().client(),
                server_port: 0,
                session: test_session("test-token"),
            },
            tmp.path(),
            "user",
            "batch".into(),
            items.into(),
            Arc::new(CancellationToken::new()),
            |_| panic!("worker ran"),
        )
        .await;
        assert!(matches!(result, Err(e) if e.contains("冲突")));
    }

    #[tokio::test]
    async fn downloads_same_length_changes_skips_only_verified_content_and_handles_cancel() {
        let tmp = tempfile::tempdir().unwrap();
        let hitsound_root = tmp.path().join("Hitsound");

        let app = Router::new()
            .route(
                "/community/1/a.wav",
                get(|headers: axum::http::HeaderMap| async move {
                    if headers
                        .get(axum::http::header::COOKIE)
                        .and_then(|v| v.to_str().ok())
                        != Some("hsb_local_token=test-token")
                    {
                        return (axum::http::StatusCode::FORBIDDEN, Vec::new());
                    }
                    (axum::http::StatusCode::OK, b"AAAA".to_vec())
                }),
            )
            .route(
                "/community/1/b.wav",
                get(|headers: axum::http::HeaderMap| async move {
                    if headers
                        .get(axum::http::header::COOKIE)
                        .and_then(|v| v.to_str().ok())
                        != Some("hsb_local_token=test-token")
                    {
                        return (axum::http::StatusCode::FORBIDDEN, Vec::new());
                    }
                    (axum::http::StatusCode::OK, b"BBBBBB".to_vec())
                }),
            );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mgr = UserSoundDownloadManager::new();
        let client = mgr.client();

        // Same-size stale bytes must be replaced, even when no digest was supplied.
        let existing_dir = hitsound_root.join("Player1").join("Pack");
        fs::create_dir_all(&existing_dir).unwrap();
        fs::write(existing_dir.join("a.wav"), b"OLD4").unwrap();
        fs::write(existing_dir.join("b.wav"), b"NO").unwrap();

        let items = vec![
            UserSoundDownloadItem {
                url: "/community/1/a.wav".to_string(),
                relative_path: "Pack/a.wav".to_string(),
                size: 4,
                sha256: None,
                visibility: None,
                owner_id: None,
            },
            UserSoundDownloadItem {
                url: "/community/1/b.wav".to_string(),
                relative_path: "Pack/b.wav".to_string(),
                size: 6,
                sha256: Some(format!("{:x}", Sha256::digest(b"BBBBBB"))),
                visibility: None,
                owner_id: None,
            },
        ];

        let cancel = Arc::new(CancellationToken::new());
        let mut events = Vec::new();
        let res = download_user_sounds(
            DownloadTransport {
                client: client.clone(),
                server_port: port,
                session: test_session("test-token"),
            },
            &hitsound_root,
            "Player1",
            "dl-1".to_string(),
            items.clone(),
            cancel,
            |ev| events.push(ev),
        )
        .await
        .unwrap();

        assert_eq!(res.total, 2);
        assert_eq!(res.skipped, 0);
        assert_eq!(res.downloaded, 2);
        assert_eq!(res.failed, 0);
        assert!(!res.cancelled);
        assert_eq!(fs::read(existing_dir.join("a.wav")).unwrap(), b"AAAA");
        assert_eq!(fs::read(existing_dir.join("b.wav")).unwrap(), b"BBBBBB");
        assert!(!events.is_empty());

        let user_root = hitsound_root.join("Player1");
        let go = CancellationToken::new();
        assert!(matches!(
            download_one_item(
                &client,
                port,
                &test_session("test-token"),
                &user_root,
                &items[1],
                &go
            )
            .await
            .unwrap(),
            ItemOutcome::Skipped(6)
        ));
        fs::write(existing_dir.join("b.wav"), b"STALE6").unwrap();
        assert!(matches!(
            download_one_item(
                &client,
                port,
                &test_session("test-token"),
                &user_root,
                &items[1],
                &go
            )
            .await
            .unwrap(),
            ItemOutcome::Downloaded(6)
        ));
        let mut wrong_digest = items[1].clone();
        wrong_digest.sha256 = Some("0".repeat(64));
        assert!(download_one_item(
            &client,
            port,
            &test_session("test-token"),
            &user_root,
            &wrong_digest,
            &go
        )
        .await
        .is_err());
        assert_eq!(fs::read(existing_dir.join("b.wav")).unwrap(), b"BBBBBB");

        // Cancelled run stops without downloading
        let cancel2 = Arc::new(CancellationToken::new());
        cancel2.cancel();
        let res2 = download_user_sounds(
            DownloadTransport {
                client,
                server_port: port,
                session: test_session("test-token"),
            },
            &hitsound_root,
            "Player2",
            "dl-2".to_string(),
            items,
            cancel2,
            |_| {},
        )
        .await
        .unwrap();
        assert!(res2.cancelled);
        assert_eq!(res2.downloaded, 0);

        server_handle.abort();
    }

    #[tokio::test]
    async fn oversized_chunked_response_removes_partial_file() {
        let tmp = tempfile::tempdir().unwrap();
        let app = Router::new().route(
            "/sounds/large.wav",
            get(|| async {
                let chunks = futures_util::stream::iter(
                    (0..65).map(|_| Ok::<_, std::io::Error>(vec![0u8; 1024 * 1024])),
                );
                axum::body::Body::from_stream(chunks)
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let manager = UserSoundDownloadManager::new();
        let result = download_user_sounds(
            DownloadTransport {
                client: manager.client(),
                server_port: port,
                session: test_session(""),
            },
            tmp.path(),
            "user",
            "large".into(),
            vec![UserSoundDownloadItem {
                url: "/sounds/large.wav".into(),
                relative_path: "pack/large.wav".into(),
                size: 0,
                sha256: None,
                visibility: None,
                owner_id: None,
            }],
            Arc::new(CancellationToken::new()),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(result.failed, 1);
        let folder = tmp.path().join("user/pack");
        assert!(!folder.join("large.wav").exists());
        assert_eq!(fs::read_dir(folder).unwrap().count(), 0);
        server.abort();
    }

    #[tokio::test]
    async fn cancellation_wakes_stalled_headers_and_body_and_removes_partial_file() {
        use tokio::io::AsyncReadExt;
        for partial_body in [false, true] {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().to_path_buf();
            let folder = root.join("Player/Pack");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("clip.wav"), b"original").unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let manager = UserSoundDownloadManager::new();
            let token = manager.register("stalled").unwrap();
            let client = manager.client();
            let handle = tokio::spawn(async move {
                download_user_sounds(
                    DownloadTransport {
                        client,
                        server_port: port,
                        session: test_session("t"),
                    },
                    &root,
                    "Player",
                    "stalled".into(),
                    vec![UserSoundDownloadItem {
                        url: "/sounds/clip.wav".into(),
                        relative_path: "Pack/clip.wav".into(),
                        size: 10,
                        sha256: None,
                        visibility: None,
                        owner_id: None,
                    }],
                    token,
                    |_| {},
                )
                .await
                .unwrap()
            });
            tokio::time::timeout(Duration::from_secs(5), async {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = [0u8; 1024];
                assert!(socket.read(&mut request).await.unwrap() > 0);
                if partial_body {
                    socket
                        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nx")
                        .await
                        .unwrap();
                    while fs::read_dir(&folder).unwrap().count() == 1 {
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                }
                manager.cancel("stalled");
                let result = handle.await.unwrap();
                assert!(result.cancelled);
                assert_eq!((result.downloaded, result.failed), (0, 0));
                assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
                assert_eq!(fs::read(folder.join("clip.wav")).unwrap(), b"original");
            })
            .await
            .expect("cancellation must not wait for the HTTP timeout");
        }
    }

    #[tokio::test]
    async fn rejects_http_redirects_and_disallowed_extensions() {
        let tmp = tempfile::tempdir().unwrap();
        let hitsound_root = tmp.path().join("Hitsound");
        let app = Router::new().route(
            "/community/1/redir.wav",
            get(|| async {
                (
                    axum::http::StatusCode::FOUND,
                    [(axum::http::header::LOCATION, "https://evil.example/payload")],
                    Vec::<u8>::new(),
                )
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mgr = UserSoundDownloadManager::new();
        let client = mgr.client();
        assert!(validate_and_resolve_dest(&hitsound_root, "Pack/evil.exe").is_err());

        let res = download_user_sounds(
            DownloadTransport {
                client,
                server_port: port,
                session: test_session("test-token"),
            },
            &hitsound_root,
            "Player1",
            "dl-redir".to_string(),
            vec![UserSoundDownloadItem {
                url: "/community/1/redir.wav".to_string(),
                relative_path: "Pack/redir.wav".to_string(),
                size: 10,
                sha256: None,
                visibility: None,
                owner_id: None,
            }],
            Arc::new(CancellationToken::new()),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(res.downloaded, 0);
        assert_eq!(res.failed, 1);

        server_handle.abort();
    }

    #[test]
    fn resolve_hitsound_root_for_prefers_data_root_when_custom_data_dir_enabled() {
        let temp = tempfile::tempdir().unwrap();
        let resolved = resolve_hitsound_root_for(temp.path(), true);
        assert_eq!(resolved, temp.path().join("Hitsound"));
    }
}
