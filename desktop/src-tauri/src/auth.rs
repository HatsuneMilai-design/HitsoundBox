use crate::net_proxy::ProxyAwareClientPool;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

const MAX_DPAPI_BYTES: usize = 64 * 1024;
const ORIGIN_LINE_PREFIX: &str = "#origin=";
static AUTH_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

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
        Err(format!("替换凭据文件失败：{err}"))
    }
    #[cfg(not(windows))]
    {
        fs::rename(src, dst).map_err(|e| {
            let _ = fs::remove_file(src);
            format!("替换凭据文件失败：{e}")
        })
    }
}

pub fn is_official_api_origin(url: &Url) -> bool {
    if url.scheme() != "https" || url.port().is_some() {
        return false;
    }
    matches!(
        url.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
        Some("hitsoundbox.com" | "www.hitsoundbox.com")
    )
}

pub fn validate_api_origin_for_launch(raw: &str, allow_custom_origin: bool) -> Result<Url, String> {
    let url = validate_api_origin(raw)?;
    if !allow_custom_origin && !is_official_api_origin(&url) {
        return Err(
            "正式版本仅允许官方云服务地址（自定义地址需配合 --data-dir 隔离目录）".to_string(),
        );
    }
    Ok(url)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStateSnapshot {
    pub signed_in: bool,
    pub user: Option<serde_json::Value>,
    pub generation: u64,
    pub online: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginStartResult {
    pub authorization_url: String,
    pub user_code: String,
    pub request_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginPollEvent {
    pub status: String,
    pub message: String,
    pub finished: bool,
    pub success: bool,
}

#[derive(Default)]
struct LoginSession {
    attempt_id: String,
    request_id: String,
    verifier: String,
    expires_ms: u64,
    active_token: u64,
}

// A credential, its verified identity and its generation are published together.
struct SessionState {
    cookie: Option<String>,
    user: Option<serde_json::Value>,
    generation: u64,
}

#[derive(Clone)]
pub(crate) struct ProxySession {
    pub(crate) cookie: Option<String>,
    pub(crate) user_id: Option<i64>,
    pub(crate) generation: u64,
}

impl SessionState {
    fn capture(&self) -> ProxySession {
        ProxySession {
            cookie: self.cookie.as_deref().and_then(session_cookie_pair),
            user_id: self
                .user
                .as_ref()
                .and_then(|u| u.get("id")?.as_i64())
                .filter(|id| *id > 0),
            generation: self.generation,
        }
    }
}

pub struct AuthManager {
    data_root: PathBuf,
    origin: Url,
    http: ProxyAwareClientPool,
    session: RwLock<SessionState>,
    online: RwLock<bool>,
    login: RwLock<LoginSession>,
    revoke_lock: tokio::sync::Mutex<()>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn validate_api_origin(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "无效的云服务地址".to_string())?;
    let host = url.host_str().unwrap_or("");
    let is_local = host.eq_ignore_ascii_case("127.0.0.1") || host.eq_ignore_ascii_case("localhost");
    let scheme_ok = url.scheme() == "https" || (is_local && url.scheme() == "http");
    if host.is_empty() || !url.username().is_empty() || url.password().is_some() || !scheme_ok {
        return Err("云服务地址必须为无用户凭据的 HTTPS 地址".to_string());
    }
    Ok(url)
}

#[cfg(windows)]
pub fn protect_credentials(plain: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut desc: Vec<u16> = "HitsoundBox session"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(plain.len()).map_err(|_| "凭据过大".to_string())?,
        pbData: plain.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &input,
            desc.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err("Windows 无法加密登录凭据".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let result = slice.to_vec();
    unsafe {
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData as *mut _);
    }
    Ok(result)
}

#[cfg(windows)]
pub fn unprotect_credentials(cipher: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(cipher.len()).map_err(|_| "凭据数据损坏".to_string())?,
        pbData: cipher.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err("登录凭据无法解密，请重新登录".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let result = slice.to_vec();
    unsafe {
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData as *mut _);
    }
    Ok(result)
}

#[cfg(not(windows))]
pub fn protect_credentials(plain: &[u8]) -> Result<Vec<u8>, String> {
    Ok(plain.to_vec())
}

#[cfg(not(windows))]
pub fn unprotect_credentials(cipher: &[u8]) -> Result<Vec<u8>, String> {
    Ok(cipher.to_vec())
}

/// Parse an `osl_session` cookie from raw Set-Cookie or legacy Qt `session.dpapi` lines.
/// Returns `Some(raw_cookie_line)` where raw line starts with `osl_session=...`.
pub fn extract_osl_session_cookie(
    raw_header: &str,
    origin_host: &str,
    require_secure: bool,
) -> Option<String> {
    let trimmed = raw_header.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut parts = trimmed.split(';');
    let first = parts.next()?.trim();
    let (name, value) = first.split_once('=')?;
    if name.trim() != "osl_session" || value.trim().is_empty() {
        return None;
    }
    let mut has_secure = false;
    for attr in parts {
        let a = attr.trim();
        if a.is_empty() {
            continue;
        }
        if a.eq_ignore_ascii_case("secure") {
            has_secure = true;
            continue;
        }
        if let Some((k, v)) = a.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "domain" {
                let d = val.trim_start_matches('.').to_ascii_lowercase();
                let h = origin_host.to_ascii_lowercase();
                let domain_match = d == h || h.ends_with(&format!(".{d}"));
                if !d.is_empty() && !domain_match {
                    return None;
                }
            } else if key == "max-age" {
                if let Ok(secs) = val.parse::<i64>() {
                    if secs <= 0 {
                        return None;
                    }
                }
            }
        }
    }
    if require_secure && !has_secure {
        return None;
    }
    Some(trimmed.to_string())
}

pub fn session_cookie_pair(raw_cookie_line: &str) -> Option<String> {
    let first = raw_cookie_line.split(';').next()?.trim();
    let (name, val) = first.split_once('=')?;
    if name.trim() == "osl_session" && !val.trim().is_empty() {
        Some(format!("osl_session={}", val.trim()))
    } else {
        None
    }
}

impl AuthManager {
    pub fn new(data_root: PathBuf, origin: Url) -> Result<Arc<Self>, String> {
        let http = ProxyAwareClientPool::new(Arc::new(|builder| {
            builder
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(45))
                .tcp_nodelay(true)
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(90))
                .http2_initial_stream_window_size(Some(2 * 1024 * 1024))
                .http2_initial_connection_window_size(Some(4 * 1024 * 1024))
                .http2_max_frame_size(Some(65_536))
                .http2_keep_alive_interval(Some(Duration::from_secs(20)))
                .http2_keep_alive_timeout(Duration::from_secs(10))
                .http2_keep_alive_while_idle(true)
                .redirect(reqwest::redirect::Policy::none())
                .user_agent(concat!(
                    "HitsoundBox/",
                    env!("CARGO_PKG_VERSION"),
                    " (Windows; tauri)"
                ))
        }));

        Self::with_http(data_root, origin, http)
    }

    pub(crate) fn with_http(
        data_root: PathBuf,
        origin: Url,
        http: ProxyAwareClientPool,
    ) -> Result<Arc<Self>, String> {
        let mgr = Arc::new(Self {
            data_root,
            origin,
            http,
            session: RwLock::new(SessionState {
                cookie: None,
                user: None,
                generation: 1,
            }),
            online: RwLock::new(true),
            login: RwLock::new(LoginSession::default()),
            revoke_lock: tokio::sync::Mutex::new(()),
        });
        let _ = mgr.load_persisted_cookie();
        Ok(mgr)
    }

    pub fn origin(&self) -> &Url {
        &self.origin
    }

    pub fn http_client(&self) -> &ProxyAwareClientPool {
        &self.http
    }

    pub fn generation(&self) -> u64 {
        self.session
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .generation
    }

    pub(crate) fn proxy_session(&self) -> ProxySession {
        self.session
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .capture()
    }

    pub(crate) fn while_current<T>(
        &self,
        generation: u64,
        f: impl FnOnce() -> T,
    ) -> Result<T, String> {
        let session = self.session.read().unwrap_or_else(|e| e.into_inner());
        if session.generation != generation {
            return Err("账号状态已变更".into());
        }
        let result = f();
        drop(session);
        Ok(result)
    }

    pub fn has_stored_session(&self) -> bool {
        self.proxy_session().cookie.is_some()
    }

    #[cfg(test)]
    pub fn cookie_header_value(&self) -> Option<String> {
        self.proxy_session().cookie
    }

    pub fn current_user_id(&self) -> Option<i64> {
        self.proxy_session().user_id
    }

    fn snapshot_locked(&self, session: &SessionState) -> AuthStateSnapshot {
        AuthStateSnapshot {
            signed_in: session.cookie.is_some() || session.user.is_some(),
            user: session.user.clone(),
            generation: session.generation,
            online: self.online.read().map(|g| *g).unwrap_or(true),
        }
    }

    pub fn snapshot(&self) -> AuthStateSnapshot {
        self.snapshot_locked(&self.session.read().unwrap_or_else(|e| e.into_inner()))
    }

    fn dpapi_path(&self) -> PathBuf {
        self.data_root.join("session.dpapi")
    }

    // Each immutable job is bound to one origin and one specific session. Never
    // take a cookie from the active account to complete an older logout.
    fn revocation_prefix(&self) -> String {
        format!(
            "revoke-{:x}-",
            Sha256::digest(self.origin.origin().ascii_serialization().as_bytes())
        )
    }

    fn revocation_path(&self, pair: &str) -> PathBuf {
        self.data_root.join(format!(
            "{}{:x}.dpapi",
            self.revocation_prefix(),
            Sha256::digest(pair.as_bytes())
        ))
    }

    fn queue_revocation(&self, pair: &str) -> Result<(), String> {
        use std::io::Write;
        fs::create_dir_all(&self.data_root).map_err(|e| e.to_string())?;
        let path = self.revocation_path(pair);
        let cipher = protect_credentials(pair.as_bytes())?;
        let mut temp =
            tempfile::NamedTempFile::new_in(&self.data_root).map_err(|e| e.to_string())?;
        temp.write_all(&cipher)
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        temp.persist(path).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn revocation_jobs(&self) -> Result<Vec<PathBuf>, String> {
        let prefix = self.revocation_prefix();
        let dir = match fs::read_dir(&self.data_root) {
            Ok(dir) => dir,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(e.to_string()),
        };
        let mut jobs = Vec::new();
        for item in dir {
            let item = item.map_err(|e| e.to_string())?;
            let name = item.file_name();
            if name
                .to_str()
                .is_some_and(|n| n.starts_with(&prefix) && n.ends_with(".dpapi"))
            {
                jobs.push(item.path());
            }
        }
        Ok(jobs)
    }

    pub async fn retry_revocations(&self) -> Result<(), String> {
        let _drain = self.revoke_lock.lock().await;
        let mut pending = false;
        for path in self.revocation_jobs()? {
            let result = self.revoke_job(&path).await;
            if result.is_err() {
                pending = true;
            }
        }
        if pending {
            Err("未能确认服务器会话撤销".into())
        } else {
            Ok(())
        }
    }

    async fn revoke_job(&self, path: &Path) -> Result<(), String> {
        let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > MAX_DPAPI_BYTES as u64 {
            return Err("无效的撤销记录".into());
        }
        let cipher = fs::read(path).map_err(|e| e.to_string())?;
        let pair =
            String::from_utf8(unprotect_credentials(&cipher)?).map_err(|_| "无效的撤销记录")?;
        if session_cookie_pair(&pair).as_deref() != Some(&pair)
            || self.revocation_path(&pair) != path
        {
            return Err("撤销记录不匹配".into());
        }
        let url = self
            .origin
            .join("/api/auth/logout")
            .map_err(|e| e.to_string())?;
        let mut response = self
            .http
            .send(|c| {
                c.post(url)
                    .header("Cookie", &pair)
                    .header("Content-Type", "application/json")
                    .timeout(Duration::from_secs(10))
                    .body("{}")
            })
            .await
            .map_err(|_| "退出服务暂不可用")?;
        if !matches!(
            response.status(),
            reqwest::StatusCode::NO_CONTENT | reqwest::StatusCode::UNAUTHORIZED
        ) {
            if response.status() != reqwest::StatusCode::OK {
                return Err("服务器尚未确认撤销".into());
            }
            let mut ack = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| "退出服务暂不可用")?
            {
                if chunk.len() > 4096 - ack.len() {
                    return Err("无效的退出响应".into());
                }
                ack.extend_from_slice(&chunk);
            }
            if !serde_json::from_slice::<serde_json::Value>(&ack).is_ok_and(|v| v["ok"] == true) {
                return Err("服务器尚未确认撤销".into());
            }
        }
        // A crash may have happened between publishing the job and clearing session.dpapi.
        // A newer persisted credential belongs to its own session and must stay untouched.
        // Decrypt outside the write lock, then verify the raw bytes did not change before clearing.
        let matching_dpapi_bytes = match fs::read(self.dpapi_path()) {
            Ok(bytes) => {
                let plain = unprotect_credentials(&bytes)?;
                let text = String::from_utf8_lossy(&plain);
                let bound = text
                    .lines()
                    .find_map(|l| l.trim().strip_prefix(ORIGIN_LINE_PREFIX));
                let same_origin = bound.map_or_else(
                    || is_official_api_origin(&self.origin),
                    |o| o.eq_ignore_ascii_case(&self.origin.origin().ascii_serialization()),
                );
                if same_origin
                    && text
                        .lines()
                        .filter(|l| !l.starts_with('#'))
                        .any(|l| session_cookie_pair(l).as_deref() == Some(&pair))
                {
                    Some(bytes)
                } else {
                    None
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        {
            let mut current = self.session.write().unwrap_or_else(|e| e.into_inner());
            if let Some(ref old_bytes) = matching_dpapi_bytes {
                match fs::read(self.dpapi_path()) {
                    Ok(latest) if latest == *old_bytes => {
                        self.persist_cookie_line(None)?;
                    }
                    Ok(_) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.to_string()),
                }
            }
            if current.capture().cookie.as_deref() == Some(&pair) {
                current.cookie = None;
                current.user = None;
                current.generation = current.generation.wrapping_add(1);
            }
        }
        fs::remove_file(path).map_err(|e| e.to_string())
    }

    fn signed_out_marker(&self) -> PathBuf {
        self.data_root.join("session.signed-out")
    }

    fn load_persisted_cookie(&self) -> Result<(), String> {
        // An inaccessible marker must never be interpreted as permission to replay a cookie.
        if self
            .signed_out_marker()
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            return Ok(());
        }
        let path = self.dpapi_path();
        if !path.is_file() {
            return Ok(());
        }
        let cipher = fs::read(&path).map_err(|e| format!("读取凭据文件失败：{e}"))?;
        if cipher.is_empty() || cipher.len() > MAX_DPAPI_BYTES {
            return Ok(());
        }
        let mut plain = unprotect_credentials(&cipher)?;
        let text = String::from_utf8_lossy(&plain).into_owned();
        plain.fill(0);
        let require_secure = self.origin.scheme() == "https";
        let host = self.origin.host_str().unwrap_or("");
        let current_origin = self.origin.origin().ascii_serialization();
        let mut recorded_origin: Option<&str> = None;
        for line in text.lines() {
            if let Some(rest) = line.trim().strip_prefix(ORIGIN_LINE_PREFIX) {
                let cleaned = rest.trim();
                if !cleaned.is_empty() {
                    recorded_origin = Some(cleaned);
                }
                break;
            }
        }
        match recorded_origin {
            Some(bound) if !bound.eq_ignore_ascii_case(&current_origin) => {
                // Never replay a session cookie bound to a different API origin.
                return Ok(());
            }
            None if !is_official_api_origin(&self.origin) => {
                // Legacy session.dpapi files without #origin= are only trusted for official origins.
                return Ok(());
            }
            _ => {}
        }
        for line in text.lines() {
            if line.trim_start().starts_with('#') {
                continue;
            }
            if let Some(cookie) = extract_osl_session_cookie(line, host, require_secure) {
                if let Some(pair) = session_cookie_pair(&cookie) {
                    if self
                        .revocation_path(&pair)
                        .try_exists()
                        .map_err(|e| e.to_string())?
                    {
                        return Ok(());
                    }
                }
                let mut session = self.session.write().unwrap_or_else(|e| e.into_inner());
                session.cookie = Some(cookie);
                session.generation = session.generation.wrapping_add(1);
                break;
            }
        }
        Ok(())
    }

    fn persist_cookie_line(&self, cookie_line: Option<&str>) -> Result<(), String> {
        fs::create_dir_all(&self.data_root).map_err(|e| format!("无法创建数据目录：{e}"))?;
        let target = self.dpapi_path();
        let seq = AUTH_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let temp = self
            .data_root
            .join(format!("session.dpapi.tmp.{}.{seq}", std::process::id()));
        let Some(line) = cookie_line.filter(|s| !s.trim().is_empty()) else {
            match fs::remove_file(&target) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(unlink) => {
                    // Windows may keep session.dpapi open. Commit an independent tombstone
                    // before reporting a local logout; startup honors it even if the cookie remains.
                    let marker = fs::File::create(self.signed_out_marker()).map_err(|e| {
                        format!("清除本地凭据失败（{unlink}），也无法保存退出标记（{e}）")
                    })?;
                    return marker
                        .sync_all()
                        .map_err(|e| format!("退出标记未能写入磁盘：{e}"));
                }
            }
        };
        let origin_line = self.origin.origin().ascii_serialization();
        let mut plain = format!("{ORIGIN_LINE_PREFIX}{origin_line}\n{line}\n").into_bytes();
        let cipher = protect_credentials(&plain)?;
        plain.fill(0);
        fs::write(&temp, &cipher).map_err(|e| format!("写入临时凭据文件失败：{e}"))?;
        atomic_replace_file(&temp, &target)?;
        match fs::remove_file(self.signed_out_marker()) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("无法解除已退出状态：{e}")),
        }
    }

    fn valid_cookie<'a>(&self, headers: impl IntoIterator<Item = &'a str>) -> Option<String> {
        let host = self.origin.host_str().unwrap_or("");
        headers
            .into_iter()
            .filter_map(|hdr| {
                extract_osl_session_cookie(hdr, host, self.origin.scheme() == "https")
            })
            .last()
    }

    fn store_cookie_locked(
        &self,
        session: &mut SessionState,
        cookie: String,
    ) -> Result<(), String> {
        // Hold the same lock through the disk commit so an older write cannot finish last.
        if let Some(pair) = session_cookie_pair(&cookie) {
            if self
                .revocation_path(&pair)
                .try_exists()
                .map_err(|e| e.to_string())?
            {
                return Err("会话已退出".into());
            }
        }
        self.persist_cookie_line(Some(&cookie))?;
        if session.cookie.as_deref().and_then(session_cookie_pair) != session_cookie_pair(&cookie) {
            session.user = None;
            session.generation = session.generation.wrapping_add(1);
        }
        session.cookie = Some(cookie);
        Ok(())
    }

    pub(crate) fn apply_response_cookies<'a>(
        &self,
        generation: u64,
        headers: impl IntoIterator<Item = &'a str>,
    ) -> Result<Option<u64>, String> {
        let cookie = self.valid_cookie(headers);
        let mut session = self.session.write().unwrap_or_else(|e| e.into_inner());
        if session.generation != generation {
            return Ok(None);
        }
        if let Some(cookie) = cookie {
            self.store_cookie_locked(&mut session, cookie)?;
        }
        Ok(Some(session.generation))
    }

    #[cfg(test)]
    pub(crate) fn absorb_set_cookies<'a>(
        &self,
        headers: impl IntoIterator<Item = &'a str>,
    ) -> Result<bool, String> {
        let Some(cookie) = self.valid_cookie(headers) else {
            return Ok(false);
        };
        self.store_cookie_locked(
            &mut self.session.write().unwrap_or_else(|e| e.into_inner()),
            cookie,
        )?;
        Ok(true)
    }

    fn clear_locked(&self, session: &mut SessionState) -> Result<(), String> {
        self.persist_cookie_line(None)?;
        session.cookie = None;
        session.user = None;
        session.generation = session.generation.wrapping_add(1);
        Ok(())
    }

    pub(crate) fn clear_if_current(&self, generation: u64) -> Result<Option<u64>, String> {
        // Always acquire login before session when both locks are needed.
        let mut login = self.login.write().unwrap_or_else(|e| e.into_inner());
        let mut session = self.session.write().unwrap_or_else(|e| e.into_inner());
        if session.generation != generation {
            return Ok(None);
        }
        Self::invalidate_login(&mut login);
        self.clear_locked(&mut session)?;
        Ok(Some(session.generation))
    }

    pub async fn refresh_user(&self) -> Result<AuthStateSnapshot, String> {
        self.refresh_for_session(self.proxy_session()).await
    }

    pub(crate) async fn refresh_for_session(
        &self,
        captured: ProxySession,
    ) -> Result<AuthStateSnapshot, String> {
        let Some(cookie) = captured.cookie else {
            return Ok(self.snapshot());
        };
        if self.generation() != captured.generation {
            return Ok(self.snapshot());
        }

        let url = self
            .origin
            .join("/api/me")
            .map_err(|_| "无效的 /api/me 地址".to_string())?;
        let req = self.http.send(|c| {
            c.get(url)
                .header("Accept", "application/json")
                .header("Cookie", cookie)
        });

        let resp = match req.await {
            Ok(r) => {
                if let Ok(mut online) = self.online.write() {
                    *online = true;
                }
                r
            }
            Err(e) => {
                if let Ok(mut online) = self.online.write() {
                    *online = false;
                }
                return Err(format!("无法连接服务器：{e}"));
            }
        };

        let status = resp.status().as_u16();
        let set_cookies: Vec<String> = resp
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(|s| s.to_string()))
            .collect();
        let body = resp
            .bytes()
            .await
            .map_err(|e| format!("读取响应失败：{e}"))?;

        if self.generation() != captured.generation {
            return Ok(self.snapshot());
        }
        if status == 401 {
            self.clear_if_current(captured.generation)?;
            return Ok(self.snapshot());
        }
        if !(200..300).contains(&status) {
            return Err(format!("刷新账号状态失败（HTTP {status}）"));
        }

        let parsed: serde_json::Value =
            serde_json::from_slice(&body).map_err(|_| "服务器返回的账号信息无效".to_string())?;
        let Some(identity) = parsed.get("user") else {
            return Err("服务器返回的账号信息无效，请重试。".to_string());
        };

        if identity.is_null() {
            self.clear_if_current(captured.generation)?;
            return Ok(self.snapshot());
        }

        let valid_id = identity
            .as_object()
            .and_then(|o| o.get("id"))
            .and_then(|v| v.as_i64())
            .is_some_and(|id| id > 0);
        if !valid_id {
            return Err("服务器返回的账号信息无效，请重试。".to_string());
        }

        let mut session = self.session.write().unwrap_or_else(|e| e.into_inner());
        if session.generation != captured.generation {
            return Ok(self.snapshot_locked(&session));
        }
        if let Some(cookie) = self.valid_cookie(set_cookies.iter().map(String::as_str)) {
            self.store_cookie_locked(&mut session, cookie)?;
        }
        if session.user.as_ref().is_none_or(|p| {
            ["id", "role", "status"]
                .iter()
                .any(|key| p.get(*key) != identity.get(*key))
        }) {
            session.generation = session.generation.wrapping_add(1);
        }
        session.user = Some(identity.clone());
        Ok(self.snapshot_locked(&session))
    }

    fn reserve_login(&self, attempt_id: &str) -> Result<u64, String> {
        if attempt_id.len() > 80 {
            return Err("登录请求编号无效".into());
        }
        let mut login = self
            .login
            .write()
            .map_err(|_| "登录状态锁异常".to_string())?;
        Self::invalidate_login(&mut login);
        login.attempt_id = attempt_id.to_owned();
        Ok(login.active_token)
    }

    pub async fn start_pkce_login(
        &self,
        attempt_id: &str,
    ) -> Result<(LoginStartResult, u64), String> {
        let token = self.reserve_login(attempt_id)?;
        let mut entropy = [0u8; 32];
        getrandom::getrandom(&mut entropy).map_err(|_| "无法生成安全随机数".to_string())?;
        let verifier = URL_SAFE_NO_PAD.encode(entropy);
        entropy.fill(0);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

        let url = self
            .origin
            .join("/api/auth/desktop/start")
            .map_err(|_| "无效的桌面登录地址".to_string())?;
        let payload = serde_json::to_vec(&serde_json::json!({
            "method": "S256",
            "challenge": challenge,
        }))
        .map_err(|e| format!("序列化登录请求失败：{e}"))?;
        let resp = self
            .http
            .send(|c| {
                c.post(url)
                    .header("Accept", "application/json")
                    .header("Content-Type", "application/json")
                    .body(payload)
            })
            .await
            .map_err(|e| format!("无法连接登录服务：{e}"))?;

        let status = resp.status().as_u16();
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("读取登录响应失败：{e}"))?;
        if status == 404 {
            return Err("正式服务尚未部署桌面登录配套。".to_string());
        }
        if !(200..300).contains(&status) {
            let msg = serde_json::from_slice::<serde_json::Value>(&bytes)
                .ok()
                .and_then(|v| {
                    v.get("hint")
                        .or_else(|| v.get("error"))
                        .and_then(|s| s.as_str())
                        .map(|s| s.to_string())
                })
                .unwrap_or_else(|| format!("启动登录失败（HTTP {status}）"));
            return Err(msg);
        }

        let body: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| "登录响应格式无效".to_string())?;
        let auth_url_str = body
            .get("authorizationUrl")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let request_id = body
            .get("requestId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let user_code = body
            .get("userCode")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        let auth_url =
            Url::parse(auth_url_str).map_err(|_| "服务器返回了无效的授权地址".to_string())?;
        if !auth_url.username().is_empty()
            || auth_url.password().is_some()
            || auth_url.scheme() != self.origin.scheme()
            || auth_url.host_str() != self.origin.host_str()
            || auth_url.port_or_known_default() != self.origin.port_or_known_default()
            || auth_url.path() != "/desktop-login"
            || request_id.is_empty()
        {
            return Err("服务器返回了无效的授权地址".to_string());
        }

        {
            let mut login = self
                .login
                .write()
                .map_err(|_| "登录状态锁异常".to_string())?;
            if login.active_token != token {
                return Err("登录请求已取消".into());
            }
            login.request_id = request_id.clone();
            login.verifier = verifier;
            login.expires_ms = now_ms() + 600_000;
        };

        Ok((
            LoginStartResult {
                authorization_url: auth_url.to_string(),
                user_code,
                request_id,
            },
            token,
        ))
    }

    pub fn cancel_login(&self, attempt_id: &str) {
        if let Ok(mut login) = self.login.write() {
            if login.attempt_id == attempt_id {
                Self::invalidate_login(&mut login);
            }
        }
    }

    fn cancel_token(&self, token: u64) {
        if let Ok(mut login) = self.login.write() {
            if login.active_token == token {
                Self::invalidate_login(&mut login);
            }
        }
    }

    fn invalidate_login(login: &mut LoginSession) {
        login.attempt_id.clear();
        login.request_id.clear();
        login.verifier.clear();
        login.expires_ms = 0;
        login.active_token = login.active_token.wrapping_add(1);
    }

    pub async fn poll_pkce_once(&self, expected_token: u64) -> Option<(LoginPollEvent, u64)> {
        let (request_id, verifier, expires_ms) = {
            let login = self.login.read().ok()?;
            if login.active_token != expected_token || login.request_id.is_empty() {
                return None;
            }
            (
                login.request_id.clone(),
                login.verifier.clone(),
                login.expires_ms,
            )
        };

        if now_ms() >= expires_ms {
            self.cancel_token(expected_token);
            return Some((
                LoginPollEvent {
                    status: "expired".into(),
                    message: "授权已过期，请重新登录".into(),
                    finished: true,
                    success: false,
                },
                0,
            ));
        }

        let url = self.origin.join("/api/auth/desktop/exchange").ok()?;
        let payload = serde_json::to_vec(&serde_json::json!({
            "requestId": request_id,
            "verifier": verifier,
        }))
        .ok()?;
        let resp = match self
            .http
            .send(|c| {
                c.post(url)
                    .header("Accept", "application/json")
                    .header("Content-Type", "application/json")
                    .body(payload)
            })
            .await
        {
            Ok(r) => r,
            Err(_) => {
                return Some((
                    LoginPollEvent {
                        status: "pending".into(),
                        message: "连接中断，等待恢复…".into(),
                        finished: false,
                        success: false,
                    },
                    5000,
                ));
            }
        };

        let status = resp.status().as_u16();
        let set_cookies: Vec<String> = resp
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(|s| s.to_string()))
            .collect();
        let bytes = resp.bytes().await.unwrap_or_default();

        // Check cancellation before applying result
        {
            let login = self.login.read().ok()?;
            if login.active_token != expected_token {
                return None;
            }
        }

        if status == 202 || status == 429 {
            return Some((
                LoginPollEvent {
                    status: "pending".into(),
                    message: "等待浏览器确认…".into(),
                    finished: false,
                    success: false,
                },
                if status == 429 { 10000 } else { 5000 },
            ));
        }

        if !(200..300).contains(&status) {
            self.cancel_token(expected_token);
            let msg = serde_json::from_slice::<serde_json::Value>(&bytes)
                .ok()
                .and_then(|v| {
                    v.get("hint")
                        .or_else(|| v.get("error"))
                        .and_then(|s| s.as_str())
                        .map(|s| s.to_string())
                })
                .unwrap_or_else(|| format!("登录失败（HTTP {status}）"));
            return Some((
                LoginPollEvent {
                    status: "error".into(),
                    message: msg,
                    finished: true,
                    success: false,
                },
                0,
            ));
        }

        let committed = {
            let mut login = self.login.write().ok()?;
            if login.active_token != expected_token {
                return None;
            }
            Self::invalidate_login(&mut login);
            let mut session = self.session.write().ok()?;
            match self.valid_cookie(set_cookies.iter().map(String::as_str)) {
                Some(cookie) => self
                    .store_cookie_locked(&mut session, cookie)
                    .map(|()| Some(session.capture())),
                None => Ok(None),
            }
        };
        let acquired = match committed {
            Ok(Some(session)) => session,
            Ok(None) => {
                return Some((
                    LoginPollEvent {
                        status: "error".into(),
                        message: "服务器未返回有效的登录凭据，请重试".into(),
                        finished: true,
                        success: false,
                    },
                    0,
                ));
            }
            Err(err) => {
                return Some((
                    LoginPollEvent {
                        status: "error".into(),
                        message: err,
                        finished: true,
                        success: false,
                    },
                    0,
                ));
            }
        };
        let _ = self.refresh_for_session(acquired).await;
        Some((
            LoginPollEvent {
                status: "success".into(),
                message: "登录成功".into(),
                finished: true,
                success: true,
            },
            0,
        ))
    }

    pub async fn logout(&self) -> Result<AuthStateSnapshot, String> {
        let local = {
            let mut login = self.login.write().unwrap_or_else(|e| e.into_inner());
            let mut session = self.session.write().unwrap_or_else(|e| e.into_inner());
            Self::invalidate_login(&mut login);
            session
                .capture()
                .cookie
                .as_deref()
                .map_or(Ok(()), |pair| self.queue_revocation(pair))
                .and_then(|()| self.clear_locked(&mut session))
                .map(|()| self.snapshot_locked(&session))
        };
        let revoked = self.retry_revocations().await.is_ok();
        match (local, revoked) {
            (Ok(snapshot), true) => Ok(snapshot),
            (Ok(_), false) => Err("此设备已退出；未能确认服务器会话撤销。".into()),
            (Err(e), true) => Err(format!("未能退出：此设备尚未持久化退出状态，请重试：{e}")),
            (Err(e), false) => Err(format!(
                "未能退出：本地凭据尚未清除，服务器也未确认撤销。请修复磁盘或网络后重试：{e}"
            )),
        }
    }
}

pub fn dpapi_test_path(dir: &Path) -> PathBuf {
    dir.join("session.dpapi")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn offline_logout_survives_restart_and_retries_only_the_old_session() {
        use axum::{routing::post, Router};
        let tmp = tempfile::tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let reachable = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let sessions = Arc::new(std::sync::Mutex::new(vec![
            "osl_session=old".to_string(),
            "osl_session=new".to_string(),
        ]));
        let (online, active) = (reachable.clone(), sessions.clone());
        let app = Router::new().route(
            "/api/auth/logout",
            post(move |headers: axum::http::HeaderMap| {
                let (online, active) = (online.clone(), active.clone());
                async move {
                    if !online.load(Ordering::SeqCst) {
                        return axum::http::StatusCode::SERVICE_UNAVAILABLE;
                    }
                    active
                        .lock()
                        .unwrap()
                        .retain(|s| s != headers["cookie"].to_str().unwrap());
                    axum::http::StatusCode::NO_CONTENT
                }
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let auth = AuthManager::new(tmp.path().into(), origin.clone()).unwrap();
        auth.absorb_set_cookies(["osl_session=old; Path=/"])
            .unwrap();
        let old_disk = fs::read(auth.dpapi_path()).unwrap();
        assert!(auth.logout().await.is_err());
        assert!(!auth.has_stored_session());
        assert!(auth.logout().await.is_err());
        // Crash between publishing the outbox job and removing the active credential.
        fs::write(auth.dpapi_path(), old_disk).unwrap();
        let restarted = AuthManager::new(tmp.path().into(), origin.clone()).unwrap();
        assert!(!restarted.has_stored_session());
        restarted
            .absorb_set_cookies(["osl_session=new; Path=/"])
            .unwrap();
        reachable.store(true, Ordering::SeqCst);
        restarted.retry_revocations().await.unwrap();
        assert!(restarted.revocation_jobs().unwrap().is_empty());
        assert_eq!(*sessions.lock().unwrap(), ["osl_session=new"]);
        assert_eq!(
            AuthManager::new(tmp.path().into(), origin)
                .unwrap()
                .cookie_header_value()
                .as_deref(),
            Some("osl_session=new")
        );
        server.abort();
    }

    #[tokio::test]
    async fn delayed_pkce_start_and_old_cancel_do_not_overwrite_the_next_login() {
        use axum::{routing::post, Json, Router};
        let tmp = tempfile::tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let first_seen = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let calls = Arc::new(AtomicU64::new(0));
        let (seen, go, url) = (
            first_seen.clone(),
            release.clone(),
            origin.join("/desktop-login").unwrap().to_string(),
        );
        let app=Router::new().route("/api/auth/desktop/start",post(move ||{
            let (seen,go,url,i)=(seen.clone(),go.clone(),url.clone(),calls.fetch_add(1,Ordering::SeqCst));
            async move{
                if i==0 {seen.notify_one();go.notified().await;}
                Json(serde_json::json!({"authorizationUrl":url,"requestId":i.to_string(),"userCode":"ABC"}))
            }
        }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let auth = AuthManager::new(tmp.path().into(), origin).unwrap();
        let old = auth.clone();
        let waiting = tokio::spawn(async move { old.start_pkce_login("first").await });
        first_seen.notified().await;
        auth.cancel_login("first");
        let (result, token) = auth.start_pkce_login("second").await.unwrap();
        release.notify_one();
        assert!(waiting.await.unwrap().is_err());
        auth.cancel_login("first");
        let login = auth.login.read().unwrap();
        assert_eq!(login.active_token, token);
        assert_eq!(login.request_id, result.request_id);
        assert_eq!(login.attempt_id, "second");
        assert!(!login.verifier.is_empty());
        server.abort();
    }

    #[tokio::test]
    async fn failed_disk_and_remote_logout_can_be_retried_without_false_success() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("credentials");
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        drop(listener);
        let auth = AuthManager::new(root.clone(), origin.clone()).unwrap();
        auth.absorb_set_cookies(["osl_session=old; Path=/"])
            .unwrap();
        let offline = tmp.path().join("disconnected");
        fs::rename(&root, &offline).unwrap();
        fs::write(&root, b"unavailable").unwrap();
        assert!(auth.logout().await.unwrap_err().contains("未能退出"));
        assert!(auth.has_stored_session());
        fs::remove_file(&root).unwrap();
        fs::rename(&offline, &root).unwrap();
        let restarted = AuthManager::new(root.clone(), origin.clone()).unwrap();
        assert!(restarted.has_stored_session());
        assert!(restarted
            .logout()
            .await
            .unwrap_err()
            .contains("此设备已退出"));
        assert!(!AuthManager::new(root, origin).unwrap().has_stored_session());
    }

    #[cfg(windows)]
    #[test]
    fn locked_dpapi_file_cannot_restore_a_signed_out_session() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_owned();
        let url = Url::parse("https://hitsoundbox.com").unwrap();
        let auth = AuthManager::new(root.clone(), url.clone()).unwrap();
        auth.absorb_set_cookies(["osl_session=old; Secure; Path=/"])
            .unwrap();
        let locked = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(auth.dpapi_path())
            .unwrap();
        assert!(auth.clear_if_current(auth.generation()).unwrap().is_some());
        assert!(auth.signed_out_marker().is_file());
        drop(locked);
        let reopened = AuthManager::new(root.clone(), url.clone()).unwrap();
        assert!(!reopened.has_stored_session());
        reopened
            .absorb_set_cookies(["osl_session=new; Secure; Path=/"])
            .unwrap();
        assert_eq!(
            AuthManager::new(root, url)
                .unwrap()
                .cookie_header_value()
                .as_deref(),
            Some("osl_session=new")
        );
    }

    #[test]
    fn stale_responses_cannot_replace_credentials_clear_login_or_commit_work() {
        let tmp = tempfile::tempdir().unwrap();
        let auth = AuthManager::new(
            tmp.path().into(),
            Url::parse("https://hitsoundbox.com").unwrap(),
        )
        .unwrap();
        auth.absorb_set_cookies(["osl_session=a; Secure; Path=/"])
            .unwrap();
        let old = auth.proxy_session();
        auth.absorb_set_cookies(["osl_session=b; Secure; Path=/"])
            .unwrap();
        let new = auth.proxy_session();
        assert_ne!(old.generation, new.generation);
        assert_eq!(old.cookie.as_deref(), Some("osl_session=a"));
        assert!(auth
            .apply_response_cookies(old.generation, ["osl_session=stale; Secure; Path=/"])
            .unwrap()
            .is_none());
        assert!(auth.clear_if_current(old.generation).unwrap().is_none());
        let committed = std::cell::Cell::new(false);
        assert!(auth
            .while_current(old.generation, || committed.set(true))
            .is_err());
        assert!(!committed.get());
        auth.while_current(new.generation, || committed.set(true))
            .unwrap();
        assert!(committed.get());
        assert_eq!(auth.proxy_session().cookie, new.cookie);
        let restored = AuthManager::new(
            tmp.path().into(),
            Url::parse("https://hitsoundbox.com").unwrap(),
        )
        .unwrap();
        assert_eq!(restored.proxy_session().cookie, new.cookie);
    }

    #[test]
    fn dpapi_roundtrip_and_cookie_extraction() {
        let secret = b"osl_session=abc123; Path=/; HttpOnly; Secure; SameSite=Lax\n";
        let cipher = protect_credentials(secret).expect("dpapi protect");
        assert_ne!(cipher.as_slice(), secret);
        let plain = unprotect_credentials(&cipher).expect("dpapi unprotect");
        assert_eq!(plain.as_slice(), secret);

        let parsed = extract_osl_session_cookie(
            "osl_session=tok_999; Domain=hitsoundbox.com; Path=/; HttpOnly; Secure",
            "hitsoundbox.com",
            true,
        );
        assert!(parsed.is_some());
        assert_eq!(
            session_cookie_pair(parsed.as_deref().unwrap()),
            Some("osl_session=tok_999".to_string())
        );

        // Reject insecure cookie on https origin
        assert!(
            extract_osl_session_cookie("osl_session=bad; Path=/", "hitsoundbox.com", true)
                .is_none()
        );
        // Reject foreign domain
        assert!(extract_osl_session_cookie(
            "osl_session=bad; Domain=evil.com; Secure",
            "hitsoundbox.com",
            true
        )
        .is_none());
    }

    #[test]
    fn validates_api_origins_strictly() {
        assert!(validate_api_origin("https://hitsoundbox.com").is_ok());
        assert!(validate_api_origin("http://127.0.0.1:8787").is_ok());
        assert!(validate_api_origin("http://hitsoundbox.com").is_err());
        assert!(validate_api_origin("https://user:pass@hitsoundbox.com").is_err());

        assert!(validate_api_origin_for_launch("https://hitsoundbox.com", false).is_ok());
        assert!(validate_api_origin_for_launch("https://www.hitsoundbox.com", false).is_ok());
        assert!(validate_api_origin_for_launch("https://attacker.example", false).is_err());
        assert!(validate_api_origin_for_launch("http://127.0.0.1:8787", false).is_err());
        assert!(validate_api_origin_for_launch("http://127.0.0.1:8787", true).is_ok());
    }

    #[test]
    fn session_dpapi_is_bound_to_origin() {
        let tmp = tempfile::tempdir().unwrap();
        let official = Url::parse("https://hitsoundbox.com").unwrap();
        let foreign = Url::parse("https://attacker.example").unwrap();

        // Persist under official origin
        let mgr1 = AuthManager::new(tmp.path().to_path_buf(), official.clone()).unwrap();
        mgr1.absorb_set_cookies(["osl_session=secret_tok; Path=/; HttpOnly; Secure; SameSite=Lax"])
            .unwrap();

        // Same origin loads the cookie
        let mgr_same = AuthManager::new(tmp.path().to_path_buf(), official.clone()).unwrap();
        assert_eq!(
            mgr_same.cookie_header_value(),
            Some("osl_session=secret_tok".to_string())
        );

        // Foreign origin must NOT load the cookie
        let mgr_foreign = AuthManager::new(tmp.path().to_path_buf(), foreign.clone()).unwrap();
        assert_eq!(mgr_foreign.cookie_header_value(), None);

        // Legacy session.dpapi without #origin= loads only for official origin
        let legacy =
            protect_credentials(b"osl_session=legacy_tok; Path=/; HttpOnly; Secure\n").unwrap();
        fs::write(dpapi_test_path(tmp.path()), legacy).unwrap();
        let mgr_legacy_ok = AuthManager::new(tmp.path().to_path_buf(), official).unwrap();
        assert_eq!(
            mgr_legacy_ok.cookie_header_value(),
            Some("osl_session=legacy_tok".to_string())
        );
        let mgr_legacy_foreign = AuthManager::new(tmp.path().to_path_buf(), foreign).unwrap();
        assert_eq!(mgr_legacy_foreign.cookie_header_value(), None);
    }
}
