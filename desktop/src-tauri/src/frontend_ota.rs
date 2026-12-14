use crate::net_proxy::ProxyAwareClientPool;
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tempfile::{Builder, NamedTempFile};
use url::Url;

const ZIP_LIMIT: u64 = 64 << 20;
const TOTAL_LIMIT: u64 = 128 << 20;
const ASSET_LIMIT: u64 = 32 << 20;

fn message(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Deserialize, Serialize)]
struct BundleState {
    schema_version: u32,
    shell_version: String,
    active_bundle: Option<String>,
    pending_bundle: Option<String>,
    pending_notes: Option<String>,
    pending_pub_date: Option<String>,
    last_good_bundle: Option<String>,
    failed_bundles: Vec<String>,
    boot_attempts: u32,
    active_confirmed: bool,
}

impl BundleState {
    fn embedded(shell: &str) -> Self {
        Self {
            schema_version: 1,
            shell_version: shell.into(),
            active_bundle: None,
            pending_bundle: None,
            pending_notes: None,
            pending_pub_date: None,
            last_good_bundle: None,
            failed_bundles: Vec::new(),
            boot_attempts: 0,
            active_confirmed: true,
        }
    }

    fn promote(&mut self, attempts: u32) {
        self.active_bundle = self.pending_bundle.take();
        self.pending_notes = None;
        self.pending_pub_date = None;
        self.active_confirmed = false;
        self.boot_attempts = attempts;
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendOtaStatus {
    shell_version: String,
    active_bundle_version: Option<String>,
    pending_bundle_version: Option<String>,
    pending_notes: Option<String>,
    pending_pub_date: Option<String>,
    last_good_bundle_version: Option<String>,
    using_ota: bool,
    boot_confirmed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendOtaCheckResult {
    status: &'static str,
    bundle_version: Option<String>,
    notes: Option<String>,
    pub_date: Option<String>,
    required_shell_version: Option<String>,
    ota_status: FrontendOtaStatus,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    bundle_version: String,
    min_shell_version: String,
    #[serde(default, rename = "builtForShellVersion")]
    built_for_shell_version: Option<String>,
    pub_date: String,
    notes: String,
    filename: String,
    size: u64,
    sha256: String,
    signature: String,
    url: Url,
}

fn valid_version(v: &str) -> bool {
    (1..=48).contains(&v.len())
        && v.as_bytes()[0].is_ascii_alphanumeric()
        && !v.contains("..")
        && v.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
}

fn safe_component(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.contains([':', '\\', '\0', '<', '>', '"', '|', '?', '*'])
        && !matches!(stem.as_str(), "CON" | "AUX" | "PRN" | "NUL")
        && !(stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
}

fn real_dir(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir() && !meta.is_symlink()
}

fn asset_path(root: &Path, version: &str, rel: &str) -> Option<PathBuf> {
    if !valid_version(version) || !rel.split('/').all(safe_component) {
        return None;
    }
    let slots = root.join("slots");
    let slot = slots.join(version);
    if !real_dir(root) || !real_dir(&slots) || !real_dir(&slot) {
        return None;
    }
    let base = slot.canonicalize().ok()?;
    let path = base.join(rel).canonicalize().ok()?;
    path.starts_with(base).then_some(path)
}

const INVENTORY: &str = ".hsb-asset-hashes";
type AssetHashes = std::collections::BTreeMap<String, String>;

fn asset_hashes(root: &Path, version: &str) -> Option<AssetHashes> {
    let file = fs::File::open(asset_path(root, version, INVENTORY)?).ok()?;
    if file.metadata().ok()?.len() > 2 << 20 {
        return None;
    }
    let hashes: AssetHashes = serde_json::from_reader(file.take((2 << 20) + 1)).ok()?;
    (hashes.len() <= 2000 && hashes.contains_key("index.html")).then_some(hashes)
}

fn verified_asset(root: &Path, version: &str, rel: &str, expected: &str) -> Option<Vec<u8>> {
    let file = fs::File::open(asset_path(root, version, rel)?).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > ASSET_LIMIT || (rel == "index.html" && meta.len() == 0) {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(ASSET_LIMIT + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 == meta.len() && format!("{:x}", Sha256::digest(&bytes)) == expected)
        .then_some(bytes)
}

fn slot_valid(root: &Path, version: &str) -> bool {
    asset_hashes(root, version).is_some_and(|assets| {
        assets
            .iter()
            .all(|(name, digest)| verified_asset(root, version, name, digest).is_some())
    })
}

fn verify_signature(bytes: &[u8], signature: &str, key: &str) -> Result<(), String> {
    fn unwrap_text(raw: &str) -> Result<String, String> {
        let raw = raw.trim();
        if raw.contains('\n') {
            return Ok(raw.to_owned());
        }
        String::from_utf8(STANDARD.decode(raw).map_err(message)?).map_err(message)
    }
    let key = PublicKey::decode(&unwrap_text(key)?).map_err(message)?;
    let sig = Signature::decode(&unwrap_text(signature)?).map_err(message)?;
    key.verify(bytes, &sig, true).map_err(message)
}

fn extract_zip(bytes: &[u8], dir: &Path) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(io::Cursor::new(bytes)).map_err(message)?;
    if zip.len() > 2000 {
        return Err("前端包文件过多".into());
    }
    let mut total = 0;
    let mut hashes = AssetHashes::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(message)?;
        let entry_name = entry.name().map_err(message)?;
        let name = entry_name.strip_suffix('/').unwrap_or(&entry_name);
        if name
            .split('/')
            .next()
            .is_some_and(|n| n.eq_ignore_ascii_case(INVENTORY))
            || !name.split('/').all(safe_component)
            || entry.is_symlink()
            || entry.enclosed_name().is_none()
        {
            return Err("前端包包含不安全路径".into());
        }
        let name = name.to_owned();
        let path = dir.join(&name);
        if entry.is_dir() {
            fs::create_dir_all(path).map_err(message)?;
            continue;
        }
        let size = entry.size();
        if size > ASSET_LIMIT || size > TOTAL_LIMIT - total {
            return Err("前端包解压后过大".into());
        }
        fs::create_dir_all(path.parent().unwrap()).map_err(message)?;
        let mut data = Vec::with_capacity(size as usize);
        (&mut entry)
            .take(size + 1)
            .read_to_end(&mut data)
            .map_err(message)?;
        let copied = data.len() as u64;
        if copied != size {
            return Err("前端包文件大小不符".into());
        }
        fs::File::create_new(path)
            .and_then(|mut file| file.write_all(&data))
            .map_err(message)?;
        hashes.insert(name.to_string(), format!("{:x}", Sha256::digest(&data)));
        total += copied;
    }
    let index = dir.join("index.html").metadata().map_err(message)?;
    if !index.is_file() || !(1..=ASSET_LIMIT).contains(&index.len()) {
        return Err("前端入口无效".into());
    }
    serde_json::to_writer(
        fs::File::create_new(dir.join(INVENTORY)).map_err(message)?,
        &hashes,
    )
    .map_err(message)?;
    Ok(())
}

struct UpdateSource {
    shell: Version,
    origin: Url,
    key: String,
    client: ProxyAwareClientPool,
}

pub struct FrontendOtaManager {
    root: PathBuf,
    source: Option<UpdateSource>,
    state: Mutex<BundleState>,
    check_lock: tokio::sync::Mutex<()>,
}

impl FrontendOtaManager {
    pub fn embedded_fallback(data_root: &Path, shell_version: &str) -> Self {
        Self {
            root: data_root.join("web-bundles"),
            source: None,
            state: Mutex::new(BundleState::embedded(shell_version)),
            check_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn new(
        data_root: &Path,
        shell_version: &str,
        api_origin: &str,
        updater_pubkey: &str,
    ) -> Result<Self, String> {
        let shell = Version::parse(shell_version).map_err(message)?;
        let root = data_root.join("web-bundles");
        for dir in [&root, &root.join("slots"), &root.join("staging")] {
            fs::create_dir_all(dir).map_err(message)?;
            if !real_dir(dir) {
                return Err("前端包目录无效".into());
            }
        }
        // Keep the verbatim absolute Windows prefix for valid version names ending in a dot.
        let root = root.canonicalize().map_err(message)?;
        let mut state = match fs::read(root.join("state.json")) {
            Ok(bytes) => serde_json::from_slice::<BundleState>(&bytes)
                .unwrap_or_else(|_| BundleState::embedded(shell_version)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => BundleState::embedded(shell_version),
            Err(e) => return Err(message(e)),
        };
        if state.schema_version != 1
            || Version::parse(&state.shell_version).map_or(true, |old| shell != old)
        {
            state = BundleState::embedded(shell_version);
        }
        if let Some(v) = state.pending_bundle.clone() {
            if slot_valid(&root, &v) && !state.failed_bundles.contains(&v) {
                state.promote(0);
            }
            state.pending_bundle = None;
            state.pending_notes = None;
            state.pending_pub_date = None;
        }
        if let Some(v) = state.active_bundle.clone() {
            if !state.active_confirmed {
                state.boot_attempts = state.boot_attempts.saturating_add(1);
            }
            let valid = slot_valid(&root, &v);
            if !valid || (!state.active_confirmed && state.boot_attempts > 2) {
                state.failed_bundles.retain(|item| item != &v);
                if valid {
                    state.failed_bundles.push(v.clone());
                }
                state.active_bundle = state.last_good_bundle.clone().filter(|g| {
                    g != &v && slot_valid(&root, g) && !state.failed_bundles.contains(g)
                });
                state.last_good_bundle = state.active_bundle.clone();
                state.active_confirmed = true;
                state.boot_attempts = 0;
            }
        }
        state
            .failed_bundles
            .drain(..state.failed_bundles.len().saturating_sub(16));
        let manager = Self {
            root,
            source: Some(UpdateSource {
                shell,
                origin: Url::parse(api_origin).map_err(message)?,
                key: updater_pubkey.into(),
                client: ProxyAwareClientPool::new(Arc::new(|builder| {
                    builder.redirect(reqwest::redirect::Policy::none())
                })),
            }),
            state: Mutex::new(state),
            check_lock: tokio::sync::Mutex::new(()),
        };
        {
            let state = manager.state.lock().unwrap();
            manager.persist(&state)?;
            manager.prune(&state);
        }
        Ok(manager)
    }

    fn persist(&self, state: &BundleState) -> Result<(), String> {
        let mut temp = NamedTempFile::new_in(&self.root).map_err(message)?;
        serde_json::to_writer(&mut temp, state).map_err(message)?;
        temp.flush().map_err(message)?;
        temp.as_file().sync_all().map_err(message)?;
        // tempfile::persist uses MoveFileExW(REPLACE_EXISTING) on Windows and rename on Unix.
        temp.persist(self.root.join("state.json"))
            .map_err(message)?;
        Ok(())
    }

    fn prune(&self, state: &BundleState) {
        let keep = [
            state.active_bundle.as_ref(),
            state.pending_bundle.as_ref(),
            state.last_good_bundle.as_ref(),
        ];
        if let Ok(dirs) = fs::read_dir(self.root.join("slots")) {
            for dir in dirs.flatten() {
                if !keep
                    .iter()
                    .flatten()
                    .any(|v| dir.file_name() == std::ffi::OsStr::new(v))
                    && real_dir(&dir.path())
                {
                    let _ = fs::remove_dir_all(dir.path());
                }
            }
        }
    }
    fn snapshot(&self, s: &BundleState) -> FrontendOtaStatus {
        FrontendOtaStatus {
            shell_version: s.shell_version.clone(),
            active_bundle_version: s.active_bundle.clone(),
            pending_bundle_version: s.pending_bundle.clone(),
            pending_notes: s.pending_notes.clone(),
            pending_pub_date: s.pending_pub_date.clone(),
            last_good_bundle_version: s.last_good_bundle.clone(),
            using_ota: s.active_bundle.is_some(),
            boot_confirmed: s.active_confirmed,
        }
    }
    pub fn status(&self) -> FrontendOtaStatus {
        self.snapshot(&self.state.lock().unwrap())
    }
    pub fn has_active_bundle(&self) -> bool {
        self.state.lock().unwrap().active_bundle.is_some()
    }

    fn retire_corrupt(&self, state: &mut BundleState, version: &str) {
        if state.active_bundle.as_deref() != Some(version) {
            return;
        }
        let mut next = state.clone();
        next.active_bundle = next
            .last_good_bundle
            .clone()
            .filter(|v| v != version && slot_valid(&self.root, v));
        next.last_good_bundle = next.active_bundle.clone();
        next.active_confirmed = true;
        next.boot_attempts = 0;
        // Even on a read-only disk stop serving an inconsistent bundle in memory.
        let _ = self.persist(&next);
        *state = next;
    }
    pub fn lookup_asset(&self, rel: &str) -> Option<(Vec<u8>, String)> {
        self.resolve_asset(rel, || None)
    }
    pub fn resolve_asset(
        &self,
        rel: &str,
        embedded: impl FnOnce() -> Option<(Vec<u8>, String)>,
    ) -> Option<(Vec<u8>, String)> {
        let mut state = self.state.lock().unwrap();
        while let Some(v) = state.active_bundle.clone() {
            if let Some(hashes) = asset_hashes(&self.root, &v) {
                let digest = hashes.get(rel)?; // unrelated/old URL is an ordinary 404
                if let Some(bytes) = verified_asset(&self.root, &v, rel, digest) {
                    return Some((bytes, crate::server::mime_type_for_path(rel).into()));
                }
            }
            self.retire_corrupt(&mut state, &v);
            // Existing documents must reload to switch versions. Never mix their assets.
            if rel != "index.html" {
                return None;
            }
        }
        drop(state);
        embedded()
    }

    fn result(&self, status: &'static str, m: Option<&Manifest>) -> FrontendOtaCheckResult {
        FrontendOtaCheckResult {
            status,
            bundle_version: m.map(|v| v.bundle_version.clone()),
            notes: m.map(|v| v.notes.clone()),
            pub_date: m.map(|v| v.pub_date.clone()),
            required_shell_version: m
                .filter(|_| status == "shellTooOld")
                .map(|v| v.min_shell_version.clone()),
            ota_status: self.status(),
        }
    }
    #[cfg(debug_assertions)]
    pub fn disabled(&self) -> FrontendOtaCheckResult {
        self.result("disabledInDev", None)
    }

    fn clear_pending(&self, state: &mut BundleState) -> Result<(), String> {
        if state.pending_bundle.is_some() || state.pending_notes.is_some() || state.pending_pub_date.is_some() {
            let mut next = state.clone();
            next.pending_bundle = None;
            next.pending_notes = None;
            next.pending_pub_date = None;
            self.persist(&next)?;
            *state = next;
        }
        self.prune(state);
        Ok(())
    }

    pub async fn check_and_stage(&self) -> Result<FrontendOtaCheckResult, String> {
        let _check = self.check_lock.lock().await;
        let source = self.source.as_ref().ok_or("前端更新不可用，正在使用内置前端")?;
        let url = source
            .origin
            .join("/api/desktop/frontend/latest.json")
            .map_err(message)?;
        let response = source
            .client
            .send(|c| c.get(url).timeout(Duration::from_secs(20)))
            .await
            .map_err(message)?;
        if matches!(response.status().as_u16(), 204 | 404) {
            self.clear_pending(&mut self.state.lock().unwrap())?;
            return Ok(self.result("upToDate", None));
        }
        let m: Manifest =
            serde_json::from_slice(&bounded_response(response, 1 << 20).await?).map_err(message)?;
        let minimum = Version::parse(&m.min_shell_version).map_err(message)?;
        let effective_target = m.built_for_shell_version.as_deref()
            .map(Version::parse).transpose().map_err(message)?
            .unwrap_or_else(|| minimum.clone());
        let filename = m
            .filename
            .strip_prefix("HitsoundBox-frontend_")
            .and_then(|f| f.strip_suffix(".zip"));
        if !valid_version(&m.bundle_version)
            || m.filename.len() > 128
            || m.filename.contains("..")
            || !filename.is_some_and(|f| {
                !f.is_empty()
                    && f.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            })
            || !(1..=ZIP_LIMIT).contains(&m.size)
            || m.sha256.len() != 64
            || !m
                .sha256
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            || m.signature.trim().is_empty()
            || m.pub_date.trim().is_empty()
            || m.url.origin() != source.origin.origin()
            || !m.url.username().is_empty()
            || m.url.password().is_some()
        {
            return Err("无效的前端更新清单".into());
        }
        let early = {
            let mut s = self.state.lock().unwrap();
            let v = Some(&m.bundle_version);
            if s.active_bundle.as_ref() == v && !slot_valid(&self.root, &m.bundle_version) {
                self.retire_corrupt(&mut s, &m.bundle_version);
            }
            if source.shell < minimum {
                Some("shellTooOld")
            } else if source.shell > effective_target || s.active_bundle.as_ref() == v {
                self.clear_pending(&mut s)?;
                Some("upToDate")
            } else if s.pending_bundle.as_ref() == v && slot_valid(&self.root, &m.bundle_version) {
                Some("readyToApply")
            } else if s.failed_bundles.contains(&m.bundle_version) {
                Some("skippedFailed")
            } else {
                None
            }
        };
        if let Some(status) = early {
            return Ok(self.result(status, Some(&m)));
        }
        let response = source
            .client
            .send(|c| c.get(m.url.clone()).timeout(Duration::from_secs(90)))
            .await
            .map_err(message)?;
        let bytes = bounded_response(response, m.size).await?;
        if bytes.len() as u64 != m.size || format!("{:x}", Sha256::digest(&bytes)) != m.sha256 {
            return Err("前端包摘要或长度不符".into());
        }
        verify_signature(&bytes, &m.signature, &source.key)?;
        let staging = Builder::new()
            .prefix(&format!("{}-", m.bundle_version))
            .tempdir_in(self.root.join("staging"))
            .map_err(message)?;
        extract_zip(&bytes, staging.path())?;
        {
            let mut state = self.state.lock().unwrap();
            let slot = self.root.join("slots").join(&m.bundle_version);
            if slot.try_exists().map_err(message)? {
                // A crash can leave an unreferenced slot before state.json is committed.
                let protected = [&state.active_bundle, &state.last_good_bundle];
                if protected.into_iter().flatten().any(|v| {
                    v == &m.bundle_version
                        || (cfg!(windows) && v.eq_ignore_ascii_case(&m.bundle_version))
                }) {
                    return Err("前端包版本已被使用".into());
                }
                fs::remove_dir_all(&slot).map_err(message)?;
            }
            fs::rename(staging.path(), &slot).map_err(message)?;
            let mut next = state.clone();
            next.pending_bundle = Some(m.bundle_version.clone());
            next.pending_notes = Some(m.notes.clone());
            next.pending_pub_date = Some(m.pub_date.clone());
            self.persist(&next)?;
            *state = next;
            self.prune(&state);
        }
        Ok(self.result("readyToApply", Some(&m)))
    }

    pub fn apply_pending(&self) -> Result<FrontendOtaStatus, String> {
        // A check may withdraw or replace this slot while waiting for its manifest.
        let _check = self.check_lock.try_lock().map_err(|_| "正在检查前端更新，请稍后重试")?;
        let mut state = self.state.lock().unwrap();
        if let Some(v) = &state.pending_bundle {
            if !slot_valid(&self.root, v) || state.failed_bundles.contains(v) {
                return Err("待应用的前端包不可用".into());
            }
            let mut next = state.clone();
            next.promote(1);
            self.persist(&next)?;
            *state = next;
        }
        Ok(self.snapshot(&state))
    }

    pub fn confirm_boot_ok(&self) -> Result<FrontendOtaStatus, String> {
        let mut state = self.state.lock().unwrap();
        if self.source.is_none() {
            return Ok(self.snapshot(&state));
        }
        let mut next = state.clone();
        next.active_confirmed = true;
        next.boot_attempts = 0;
        next.last_good_bundle = next.active_bundle.clone();
        self.persist(&next)?;
        *state = next;
        self.prune(&state);
        Ok(self.snapshot(&state))
    }
}

async fn bounded_response(mut res: reqwest::Response, limit: u64) -> Result<Vec<u8>, String> {
    if !res.status().is_success() {
        return Err(format!("前端更新请求失败 ({})", res.status()));
    }
    if res.content_length().is_some_and(|n| n > limit) {
        return Err("前端更新响应过大".into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(message)? {
        if chunk.len() as u64 > limit - data.len() as u64 {
            return Err("前端更新响应过大".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use tempfile::tempdir;

    // A DEFLATE archive signed with an ephemeral test key.
    const ARCHIVE: &str = "UEsDBBQAAAAIAAAAIVC5+otbBQAAAAMAAAAKAAAAaW5kZXguaHRtbPMPcQQAUEsBAhQAFAAAAAgAAAAhULn6i1sFAAAAAwAAAAoAAAAAAAAAAAAAAAAAAAAAAGluZGV4Lmh0bWxQSwUGAAAAAAEAAQA4AAAALQAAAAAA";
    const KEY: &str =
        "untrusted comment: test\nRWQxMjM0NTY3OKDj9ps2ZCb7Wplr45A19dQ2eWbprczaSlmbKERJkfN5";
    const SIG: &str = "untrusted comment: test\nRUQxMjM0NTY3OAIJ5xqxbYqCUgypQXIJUhbYmKNWVwlq/qOrMZZausRkjY4fFpgYORx4ZokdMSq0lTE23M7yOsp3KclgguL64Qk=\ntrusted comment: test fixture\n0fMNFKSccnYPSWQB2Gi1UEVCRBrn2J55rq6WKVHco/Ez71c71Q0twoN/rFWWLlAEIsm9Sz5OhVX/z6wH7I2CBw==";

    fn open(root: &Path, shell: &str) -> FrontendOtaManager {
        FrontendOtaManager::new(root, shell, "http://127.0.0.1", KEY).unwrap()
    }

    fn seed(root: &Path, active: Option<&str>, pending: Option<&str>, good: Option<&str>) {
        let dir = root.join("web-bundles");
        for v in [active, pending, good].into_iter().flatten() {
            let slot = dir.join("slots").join(v);
            fs::create_dir_all(&slot).unwrap();
            fs::write(slot.join("index.html"), v).unwrap();
            fs::write(
                slot.join(INVENTORY),
                serde_json::json!({"index.html":format!("{:x}",Sha256::digest(v.as_bytes()))})
                    .to_string(),
            )
            .unwrap();
        }
        fs::write(dir.join("state.json"), serde_json::json!({
            "schema_version":1,"shell_version":"1.1.0","active_bundle":active,
            "pending_bundle":pending,"last_good_bundle":good,"failed_bundles":[],
            "boot_attempts":0,"active_confirmed":true,"pending_notes":"notes","pending_pub_date":null
        }).to_string()).unwrap();
    }

    #[test]
    fn third_unconfirmed_boot_rolls_back_and_quarantines() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("good"), Some("candidate"), Some("good"));
        for _ in 0..2 {
            let ota = open(dir.path(), "1.1.0");
            assert_eq!(
                ota.status().active_bundle_version.as_deref(),
                Some("candidate")
            );
            assert!(!ota.status().boot_confirmed);
        }
        let ota = open(dir.path(), "1.1.0");
        assert_eq!(ota.status().active_bundle_version.as_deref(), Some("good"));
        assert!(ota.status().boot_confirmed);
        let disk: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.path().join("web-bundles/state.json")).unwrap())
                .unwrap();
        assert_eq!(disk["failed_bundles"][0], "candidate");
        assert!(!dir.path().join("web-bundles/slots/candidate").exists());
    }

    #[test]
    fn downgraded_shell_drops_active_pending_and_last_good_before_boot() {
        let dir = tempdir().unwrap();
        seed(
            dir.path(),
            Some("new-active"),
            Some("new-pending"),
            Some("new-good"),
        );
        let ota = open(dir.path(), "1.0.9");
        assert!(!ota.status().using_ota);
        assert!(ota.status().pending_bundle_version.is_none());
        assert!(ota.status().last_good_bundle_version.is_none());
        assert!(open(dir.path(), "1.0.9")
            .status()
            .active_bundle_version
            .is_none());
    }

    #[test]
    fn shell_upgrade_resets_and_prunes_before_promotion() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("a"), Some("b"), Some("a"));
        let ota = open(dir.path(), "1.10.0");
        assert!(!ota.status().using_ota);
        assert!(ota.status().pending_notes.is_none());
        assert!(ota.status().last_good_bundle_version.is_none());
        assert_eq!(
            fs::read_dir(dir.path().join("web-bundles/slots"))
                .unwrap()
                .count(),
            0
        );
    }

    #[test]
    fn missing_active_rolls_back_and_only_index_falls_back_to_embedded() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("broken"), None, Some("ok"));
        fs::remove_file(dir.path().join("web-bundles/slots/broken/index.html")).unwrap();
        let ota = open(dir.path(), "1.1.0");
        let embedded = || Some((b"embedded".to_vec(), String::new()));
        assert_eq!(ota.resolve_asset("index.html", embedded).unwrap().0, b"ok");
        assert!(ota.resolve_asset("old.js", embedded).is_none());
        for path in [
            "../state.json",
            "/index.html",
            "C:/index.html",
            "a\\index.html",
            "a\0b",
        ] {
            assert!(ota.lookup_asset(path).is_none());
        }
        fs::remove_file(dir.path().join("web-bundles/slots/ok/index.html")).unwrap();
        assert_eq!(
            ota.resolve_asset("index.html", embedded).unwrap().0,
            b"embedded"
        );
        assert_eq!(
            ota.resolve_asset("old.css", embedded).unwrap().0,
            b"embedded"
        );
        let ota = open(dir.path(), "1.1.0");
        assert_eq!(
            ota.resolve_asset("old.js", embedded).unwrap().0,
            b"embedded"
        );
    }

    #[test]
    fn confirmed_slot_missing_entry_script_falls_back_on_boot_and_can_be_reinstalled() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("v1"), None, Some("v1"));
        let slot = dir.path().join("web-bundles/slots/v1");
        let index = b"<script type=module src='/entry.js'></script>";
        fs::write(slot.join("index.html"), index).unwrap();
        fs::write(slot.join("entry.js"), b"ok").unwrap();
        fs::write(slot.join(INVENTORY),serde_json::json!({"index.html":format!("{:x}",Sha256::digest(index)),"entry.js":format!("{:x}",Sha256::digest(b"ok"))}).to_string()).unwrap();
        assert!(
            open(dir.path(), "1.1.0")
                .confirm_boot_ok()
                .unwrap()
                .using_ota
        );
        fs::remove_file(slot.join("entry.js")).unwrap();
        let repaired = open(dir.path(), "1.1.0");
        assert!(!repaired.status().using_ota);
        assert!(repaired.state.lock().unwrap().failed_bundles.is_empty());
        assert_eq!(
            repaired
                .resolve_asset("index.html", || Some((b"embedded".to_vec(), String::new())))
                .unwrap()
                .0,
            b"embedded"
        );
    }

    #[test]
    fn nested_assets_obey_slot_and_file_size_boundaries() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("a"), None, Some("a"));
        let slot = dir.path().join("web-bundles/slots/a");
        fs::create_dir(slot.join("assets")).unwrap();
        fs::write(slot.join("assets/app.mjs"), b"app").unwrap();
        fs::write(slot.join(INVENTORY),serde_json::json!({"index.html":format!("{:x}",Sha256::digest(b"a")), "assets/app.mjs":format!("{:x}",Sha256::digest(b"app"))}).to_string()).unwrap();
        fs::File::create(slot.join("large"))
            .unwrap()
            .set_len(ASSET_LIMIT + 1)
            .unwrap();
        let ota = open(dir.path(), "1.1.0");
        assert_eq!(ota.lookup_asset("assets/app.mjs").unwrap().0, b"app");
        assert!(ota.lookup_asset("large").is_none());
        let other = dir.path().join("other");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("test.txt"), b"outside").unwrap();
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd")
            .current_dir(&slot)
            .args(["/d", "/c", "mklink", "/j", "link"])
            .arg(&other)
            .output()
            .unwrap()
            .status
            .success());
        #[cfg(unix)]
        std::os::unix::fs::symlink(other, slot.join("link")).unwrap();
        assert!(ota.lookup_asset("link/test.txt").is_none());
    }

    #[test]
    fn zip_symlinks_are_rejected_even_with_a_valid_entry_document() {
        let dir = tempdir().unwrap();
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file("index.html", opts).unwrap();
        zip.write_all(b"page").unwrap();
        zip.add_symlink("alias", "index.html", opts).unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        assert!(extract_zip(&bytes, dir.path()).is_err());
    }

    #[test]
    fn slots_accept_the_manifest_version_alphabet_including_a_final_dot() {
        let dir = tempdir().unwrap();
        let ota = open(dir.path(), "1.1.0");
        let slots = ota.root.join("slots").canonicalize().unwrap();
        fs::create_dir(slots.join("preview.")).unwrap();
        fs::write(slots.join("preview.").join("index.html"), b"preview").unwrap();
        fs::write(
            slots.join("preview.").join(INVENTORY),
            serde_json::json!({"index.html":format!("{:x}",Sha256::digest(b"preview"))})
                .to_string(),
        )
        .unwrap();
        assert!(slot_valid(&ota.root, "preview."));
    }

    #[test]
    fn verifies_raw_and_wrapped_signatures_and_rejects_changed_bytes() {
        let bytes = STANDARD.decode(ARCHIVE).unwrap();
        for sig in [SIG.to_owned(), STANDARD.encode(SIG)] {
            assert!(verify_signature(&bytes, &sig, &STANDARD.encode(KEY)).is_ok());
            assert!(verify_signature(b"changed", &sig, KEY).is_err());
        }
    }

    #[test]
    fn zip_paths_and_empty_entry_document_are_rejected_in_staging() {
        for name in [
            "../outside",
            "/absolute",
            "a\\b",
            "C:/outside",
            "index.html",
        ] {
            let dir = tempdir().unwrap();
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            zip.start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            if name != "index.html" {
                zip.write_all(b"x").unwrap();
                zip.start_file("index.html", zip::write::SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(b"page").unwrap();
            }
            let bytes = zip.finish().unwrap().into_inner();
            let staging = dir.path().join("staging");
            fs::create_dir(&staging).unwrap();
            assert!(extract_zip(&bytes, &staging).is_err());
            assert!(!dir.path().join("outside").exists());
        }
    }

    #[tokio::test]
    async fn check_reports_empty_minimum_and_failed_versions_and_rejects_invalid_downloads() {
        use axum::{http::StatusCode, routing::get, Json, Router};
        use std::sync::{Arc, RwLock};
        let dir = tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let bytes = STANDARD.decode(ARCHIVE).unwrap();
        let valid = serde_json::json!({ "bundleVersion":"test", "minShellVersion":"1.1.0",
            "pubDate":"2026-12-08T00:00:00Z","notes":"","filename":"HitsoundBox-frontend_test.zip",
            "size":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes)),"signature":SIG,
            "url":format!("{origin}/zip") });
        let reply = Arc::new(RwLock::new((StatusCode::OK, valid.clone())));
        let current = reply.clone();
        let app = Router::new()
            .route(
                "/api/desktop/frontend/latest.json",
                get(move || async move {
                    let (code, manifest) = current.read().unwrap().clone();
                    (code, Json(manifest))
                }),
            )
            .route("/zip", get(move || async move { bytes }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let ota = FrontendOtaManager::new(dir.path(), "1.1.0", &origin, KEY).unwrap();
        for code in [StatusCode::NO_CONTENT, StatusCode::NOT_FOUND] {
            reply.write().unwrap().0 = code;
            assert_eq!(ota.check_and_stage().await.unwrap().status, "upToDate");
        }
        *reply.write().unwrap() = (StatusCode::OK, valid.clone());
        reply.write().unwrap().1["minShellVersion"] = "1.10.0".into();
        let result = ota.check_and_stage().await.unwrap();
        assert_eq!(result.status, "shellTooOld");
        assert_eq!(result.required_shell_version.as_deref(), Some("1.10.0"));
        for (field, value) in [
            ("sha256", "a".repeat(64)),
            ("signature", "invalid".into()),
            ("url", "https://example.invalid/file".into()),
        ] {
            let mut invalid = valid.clone();
            invalid[field] = value.into();
            reply.write().unwrap().1 = invalid;
            assert!(ota.check_and_stage().await.is_err());
            assert!(ota.status().pending_bundle_version.is_none());
        }
        reply.write().unwrap().1 = valid;
        ota.state.lock().unwrap().failed_bundles.push("test".into());
        assert_eq!(ota.check_and_stage().await.unwrap().status, "skippedFailed");
        server.abort();
    }

    #[tokio::test]
    async fn withdrawal_clears_only_pending_and_transport_errors_keep_it_applicable() {
        use axum::{http::StatusCode, routing::get, Json, Router};
        use std::sync::{Arc, RwLock};

        let dir = tempdir().unwrap();
        seed(dir.path(), Some("active"), None, Some("active"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let bytes = STANDARD.decode(ARCHIVE).unwrap();
        let manifest = serde_json::json!({
            "bundleVersion":"candidate", "minShellVersion":"1.0.0", "builtForShellVersion":"1.2.0",
            "pubDate":"2026-12-08T00:00:00Z","notes":"notes","filename":"HitsoundBox-frontend_candidate.zip",
            "size":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes)),"signature":SIG,
            "url":format!("{origin}/zip")
        });
        let reply = Arc::new(RwLock::new((StatusCode::OK, manifest.clone())));
        let current = reply.clone();
        let app = Router::new()
            .route("/api/desktop/frontend/latest.json", get(move || async move {
                let (code, manifest) = current.read().unwrap().clone();
                (code, Json(manifest))
            }))
            .route("/zip", get(move || async move { bytes }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let ota = FrontendOtaManager::new(dir.path(), "1.1.0", &origin, KEY).unwrap();
        let mut old_target = manifest.clone();
        old_target["builtForShellVersion"] = "1.0.9".into();
        let mut legacy = manifest.clone();
        legacy.as_object_mut().unwrap().remove("builtForShellVersion");
        let mut active = manifest.clone();
        active["bundleVersion"] = "active".into();
        for withdrawal in [
            (StatusCode::NO_CONTENT, serde_json::Value::Null),
            (StatusCode::NOT_FOUND, serde_json::Value::Null),
            (StatusCode::OK, old_target),
            (StatusCode::OK, legacy),
            (StatusCode::OK, active),
        ] {
            *reply.write().unwrap() = (StatusCode::OK, manifest.clone());
            assert_eq!(ota.check_and_stage().await.unwrap().status, "readyToApply");
            *reply.write().unwrap() = withdrawal;
            let path = ota.root.join("state.json");
            let backup = ota.root.join("state.backup");
            fs::rename(&path, &backup).unwrap();
            fs::create_dir(&path).unwrap();
            assert!(ota.check_and_stage().await.is_err());
            assert_eq!(ota.status().pending_bundle_version.as_deref(), Some("candidate"));
            assert!(ota.root.join("slots/candidate/index.html").is_file());
            fs::remove_dir(&path).unwrap();
            fs::rename(backup, path).unwrap();
            let result = ota.check_and_stage().await.unwrap();
            assert_eq!(result.status, "upToDate");
            assert!(result.ota_status.pending_bundle_version.is_none());
            let disk: BundleState = serde_json::from_slice(&fs::read(ota.root.join("state.json")).unwrap()).unwrap();
            assert!(disk.pending_bundle.is_none() && disk.pending_notes.is_none() && disk.pending_pub_date.is_none());
            assert_eq!(disk.active_bundle.as_deref(), Some("active"));
            assert_eq!(disk.last_good_bundle.as_deref(), Some("active"));
            assert!(ota.root.join("slots/active/index.html").is_file());
            assert!(!ota.root.join("slots/candidate").exists());
            assert_eq!(open(dir.path(), "1.1.0").status().active_bundle_version.as_deref(), Some("active"));
        }
        *reply.write().unwrap() = (StatusCode::OK, manifest.clone());
        assert_eq!(ota.check_and_stage().await.unwrap().status, "readyToApply");
        reply.write().unwrap().1["builtForShellVersion"] = "01.2.0".into();
        assert!(ota.check_and_stage().await.is_err());
        reply.write().unwrap().0 = StatusCode::SERVICE_UNAVAILABLE;
        assert!(ota.check_and_stage().await.is_err());
        server.abort();
        let _ = server.await;
        assert!(ota.check_and_stage().await.is_err());
        assert_eq!(ota.status().pending_notes.as_deref(), Some("notes"));
        assert_eq!(ota.apply_pending().unwrap().active_bundle_version.as_deref(), Some("candidate"));
    }

    #[tokio::test]
    async fn staged_once_across_concurrent_checks_then_apply_and_confirm() {
        use axum::{routing::get, Json, Router};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let dir = tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let bytes = STANDARD.decode(ARCHIVE).unwrap();
        let manifest = serde_json::json!({"bundleVersion":"b1","minShellVersion":"1.1.0",
            "pubDate":"2026-12-01T00:00:00Z","notes":"fresh","filename":"HitsoundBox-frontend_b1.zip",
            "size":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes)),"signature":SIG,
            "url":format!("{origin}/zip")});
        let downloads = Arc::new(AtomicUsize::new(0));
        let count = downloads.clone();
        let app = Router::new()
            .route(
                "/api/desktop/frontend/latest.json",
                get(move || async { Json(manifest) }),
            )
            .route(
                "/zip",
                get(move || async move {
                    count.fetch_add(1, Ordering::SeqCst);
                    bytes
                }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let ota = FrontendOtaManager::new(dir.path(), "1.1.0", &origin, KEY).unwrap();
        let (a, b) = tokio::join!(ota.check_and_stage(), ota.check_and_stage());
        assert_eq!(a.unwrap().status, "readyToApply");
        assert_eq!(b.unwrap().status, "readyToApply");
        assert_eq!(downloads.load(Ordering::SeqCst), 1);
        assert!(!ota.has_active_bundle());
        // Force the atomic destination replacement to fail and check that retry is safe.
        let (checked, applied) = tokio::join!(biased; ota.check_and_stage(), async { ota.apply_pending() });
        assert_eq!(checked.unwrap().status, "readyToApply");
        assert!(applied.is_err());
        assert!(!ota.has_active_bundle());
        let state_path = dir.path().join("web-bundles/state.json");
        let backup = state_path.with_extension("backup");
        fs::rename(&state_path, &backup).unwrap();
        fs::create_dir(&state_path).unwrap();
        assert!(ota.apply_pending().is_err());
        assert!(!ota.has_active_bundle());
        assert_eq!(ota.status().pending_bundle_version.as_deref(), Some("b1"));
        fs::remove_dir(&state_path).unwrap();
        fs::rename(backup, state_path).unwrap();
        assert_eq!(
            ota.apply_pending()
                .unwrap()
                .active_bundle_version
                .as_deref(),
            Some("b1")
        );
        assert!(!ota.apply_pending().unwrap().boot_confirmed);
        assert_eq!(ota.lookup_asset("index.html").unwrap().0, b"OTA");
        assert_eq!(ota.check_and_stage().await.unwrap().status, "upToDate");
        assert!(ota.confirm_boot_ok().unwrap().boot_confirmed);
        assert_eq!(
            open(dir.path(), "1.1.0")
                .status()
                .last_good_bundle_version
                .as_deref(),
            Some("b1")
        );
        fs::write(ota.root.join("slots/b1/index.html"), b"BAD").unwrap();
        assert_eq!(ota.check_and_stage().await.unwrap().status, "readyToApply");
        assert_eq!(downloads.load(Ordering::SeqCst), 2);
        assert!(!ota.has_active_bundle());
        ota.apply_pending().unwrap();
        assert_eq!(ota.lookup_asset("index.html").unwrap().0, b"OTA");
        #[cfg(windows)]
        {
            let other = tempdir().unwrap();
            seed(other.path(), Some("B1"), None, Some("B1"));
            let alias = FrontendOtaManager::new(other.path(), "1.1.0", &origin, KEY).unwrap();
            assert!(
                alias.check_and_stage().await.is_err(),
                "a case alias must not replace the live slot"
            );
            assert_eq!(alias.lookup_asset("index.html").unwrap().0, b"B1");
        }
        server.abort();
    }
}
