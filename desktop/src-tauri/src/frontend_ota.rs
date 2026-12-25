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
    // Published atomically with the slot names. Never trust digests from state.json.
    #[serde(skip)]
    active_hashes: Option<Arc<AssetHashes>>,
    #[serde(skip)]
    good_hashes: Option<Arc<AssetHashes>>,
    // In-process boot generation and last generation whose index.html was actually served.
    #[serde(skip)]
    boot_generation: u64,
    #[serde(skip)]
    served_boot_generation: u64,
    #[serde(skip)]
    boot_token_injected_generation: u64,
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
            active_hashes: None,
            good_hashes: None,
            boot_generation: 1,
            served_boot_generation: 0,
            boot_token_injected_generation: 0,
        }
    }

    fn boot_token(&self) -> String {
        format!(
            "g{}:{}",
            self.boot_generation,
            self.active_bundle.as_deref().unwrap_or("embedded")
        )
    }

    fn promote(&mut self, attempts: u32, hashes: Arc<AssetHashes>) {
        self.active_bundle = self.pending_bundle.take();
        self.active_hashes = Some(hashes);
        self.pending_notes = None;
        self.pending_pub_date = None;
        self.active_confirmed = false;
        self.boot_attempts = attempts;
        self.boot_generation = self.boot_generation.saturating_add(1).max(1);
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
    boot_token: String,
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

// Both inputs use valid_version's ASCII alphabet. Compare arbitrarily long decimal runs
// by significant length and bytes, without parsing into a fixed-width integer.
fn compare_bundle_versions(mut a: &str, mut b: &str) -> std::cmp::Ordering {
    fn number(s: &str) -> (&str, &str) {
        let (digits, rest) = s.split_at(s.bytes().take_while(u8::is_ascii_digit).count());
        (digits.trim_start_matches('0'), rest)
    }
    while !a.is_empty() && !b.is_empty() {
        let (left, right) = (a.as_bytes()[0], b.as_bytes()[0]);
        let order = if left.is_ascii_digit() && right.is_ascii_digit() {
            let (x, rest_a) = number(a);
            let (y, rest_b) = number(b);
            (a, b) = (rest_a, rest_b);
            x.len().cmp(&y.len()).then_with(|| x.cmp(y))
        } else {
            (a, b) = (&a[1..], &b[1..]);
            left.cmp(&right)
        };
        if !order.is_eq() {
            return order;
        }
    }
    a.len().cmp(&b.len())
}

fn reject_downgrade(state: &BundleState, candidate: &str) -> Result<(), String> {
    for v in [&state.active_bundle, &state.last_good_bundle]
        .into_iter()
        .flatten()
    {
        if !valid_version(v) || (v != candidate && !compare_bundle_versions(candidate, v).is_gt()) {
            return Err(format!(
                "拒绝前端包降级或重复版本：{candidate}（已安装 {v}）"
            ));
        }
    }
    Ok(())
}

const BUNDLE_MANIFEST: &str = ".hsb-ota-manifest.json";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignedManifest {
    kind: String,
    bundle_version: String,
    min_shell_version: String,
    built_for_shell_version: String,
}

fn validate_signed_manifest(dir: &Path, m: &Manifest, target: &Version) -> Result<(), String> {
    let file = fs::File::open(dir.join(BUNDLE_MANIFEST)).map_err(|_| "缺少前端包内清单")?;
    if file.metadata().map_err(message)?.len() > 16 * 1024 {
        return Err("前端包内清单过大".into());
    }
    let signed: SignedManifest =
        serde_json::from_reader(file.take(16 * 1024)).map_err(|_| "无效的前端包内清单")?;
    if signed.kind != "frontend-ota"
        || signed.bundle_version != m.bundle_version
        || signed.min_shell_version != m.min_shell_version
        || signed.built_for_shell_version != target.to_string()
    {
        return Err("前端包内清单与更新清单不匹配".into());
    }
    Ok(())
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

#[cfg(test)]
thread_local! {
    static ON_VERIFY: std::cell::Cell<Option<Box<dyn FnOnce()>>> = const { std::cell::Cell::new(None) };
}

fn bundle_supports_boot_token(root: &Path, version: &str, hashes: &AssetHashes) -> bool {
    let Some(digest) = hashes.get(BUNDLE_MANIFEST) else {
        return false;
    };
    let Some(bytes) = verified_asset(root, version, BUNDLE_MANIFEST, digest) else {
        return false;
    };
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return false;
    };
    val.get("bootTokenProtocol")
        .and_then(|v| v.as_u64())
        .is_some_and(|v| v >= 1)
}

fn verified_asset(root: &Path, version: &str, rel: &str, expected: &str) -> Option<Vec<u8>> {
    #[cfg(test)]
    if let Some(check) = ON_VERIFY.take() {
        check();
    }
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

fn verify_slot(root: &Path, version: &str, hashes: &AssetHashes) -> bool {
    hashes
        .iter()
        .all(|(name, digest)| verified_asset(root, version, name, digest).is_some())
}

fn verified_inventory(root: &Path, version: &str) -> Option<Arc<AssetHashes>> {
    let hashes = asset_hashes(root, version)?;
    verify_slot(root, version, &hashes).then(|| Arc::new(hashes))
}

fn slot_valid(root: &Path, version: &str) -> bool {
    verified_inventory(root, version).is_some()
}

fn verify_signature(bytes: &[u8], signature: &str, key: &str, version: &str) -> Result<(), String> {
    fn unwrap_text(raw: &str) -> Result<String, String> {
        let raw = raw.trim();
        if raw.contains('\n') {
            return Ok(raw.to_owned());
        }
        String::from_utf8(STANDARD.decode(raw).map_err(message)?).map_err(message)
    }
    let key = PublicKey::decode(&unwrap_text(key)?).map_err(message)?;
    let sig = Signature::decode(&unwrap_text(signature)?).map_err(message)?;
    key.verify(bytes, &sig, true).map_err(message)?;
    let mut versions = sig
        .trusted_comment()
        .split('\t')
        .filter_map(|p| p.strip_prefix("version:"));
    if versions.next() != Some(version) || versions.next().is_some() {
        return Err("前端包签名版本与更新清单不匹配".into());
    }
    Ok(())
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
        if name.split('/').next().is_some_and(|n| {
            n.eq_ignore_ascii_case(INVENTORY)
                || (n.eq_ignore_ascii_case(BUNDLE_MANIFEST)
                    && (name != BUNDLE_MANIFEST || entry.is_dir()))
        }) || !name.split('/').all(safe_component)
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
    // Serialize state.json commits and pruning only. Readers never wait on this gate.
    commit_lock: Mutex<()>,
    check_lock: tokio::sync::Mutex<()>,
}

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl FrontendOtaManager {
    pub fn embedded_fallback(data_root: &Path, shell_version: &str) -> Self {
        Self {
            root: data_root.join("web-bundles"),
            source: None,
            state: Mutex::new(BundleState::embedded(shell_version)),
            commit_lock: Mutex::new(()),
            check_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn new(
        data_root: &Path,
        shell_version: &str,
        api_origin: &str,
        updater_pubkey: &str,
    ) -> Result<Self, String> {
        // Opening a production slot already promotes pending bundles and counts boot attempts.
        if cfg!(debug_assertions) && std::env::var("HSB_ENABLE_DEV_OTA").as_deref() != Ok("1") {
            // Preserve startup diagnostics for a blocked store without creating or replacing files.
            let root = data_root.join("web-bundles");
            if root.try_exists().map_err(message)? && !real_dir(&root) {
                return Err("前端包目录无效".into());
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                use windows_sys::Win32::Storage::FileSystem::{
                    DELETE, FILE_FLAG_OPEN_REPARSE_POINT,
                };
                // Probe the sharing right needed by atomic replacement. No delete-on-close.
                if let Err(e) = fs::OpenOptions::new()
                    .access_mode(DELETE)
                    .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                    .open(root.join("state.json"))
                {
                    if e.kind() != io::ErrorKind::NotFound {
                        return Err(message(e));
                    }
                }
            }
            return Ok(Self::embedded_fallback(data_root, shell_version));
        }
        Self::open_enabled(data_root, shell_version, api_origin, updater_pubkey)
    }

    fn open_enabled(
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
            if let Some(hashes) =
                verified_inventory(&root, &v).filter(|_| !state.failed_bundles.contains(&v))
            {
                state.promote(0, hashes);
            }
            state.pending_bundle = None;
            state.pending_notes = None;
            state.pending_pub_date = None;
        }
        if let Some(v) = state.active_bundle.clone() {
            if !state.active_confirmed {
                state.boot_attempts = state.boot_attempts.saturating_add(1);
            }
            if state.active_hashes.is_none() {
                state.active_hashes = verified_inventory(&root, &v);
            }
            let valid = state.active_hashes.is_some();
            if !valid || (!state.active_confirmed && state.boot_attempts > 2) {
                state.failed_bundles.retain(|item| item != &v);
                if valid {
                    state.failed_bundles.push(v.clone());
                }
                state.active_hashes = state
                    .last_good_bundle
                    .as_ref()
                    .filter(|g| *g != &v && !state.failed_bundles.contains(g))
                    .and_then(|g| verified_inventory(&root, g));
                state.active_bundle = state
                    .active_hashes
                    .as_ref()
                    .and(state.last_good_bundle.clone());
                state.last_good_bundle = state.active_bundle.clone();
                state.active_confirmed = true;
                state.boot_attempts = 0;
            }
        }
        state.good_hashes = if state.last_good_bundle == state.active_bundle {
            state.active_hashes.clone()
        } else {
            state
                .last_good_bundle
                .as_ref()
                .and_then(|g| asset_hashes(&root, g))
                .map(Arc::new)
        };
        state
            .failed_bundles
            .drain(..state.failed_bundles.len().saturating_sub(16));
        state.boot_generation = 1;
        state.served_boot_generation = 0;
        state.boot_token_injected_generation = 0;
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
            commit_lock: Mutex::new(()),
            check_lock: tokio::sync::Mutex::new(()),
        };
        {
            let state = lock_unpoisoned(&manager.state).clone();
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
            boot_token: s.boot_token(),
        }
    }
    pub fn status(&self) -> FrontendOtaStatus {
        self.snapshot(&lock_unpoisoned(&self.state))
    }
    pub fn has_active_bundle(&self) -> bool {
        lock_unpoisoned(&self.state).active_bundle.is_some()
    }

    fn retire_corrupt(&self, version: &str, hashes: &Arc<AssetHashes>) {
        let old = lock_unpoisoned(&self.state).clone();
        let fallback = old
            .last_good_bundle
            .as_ref()
            .zip(old.good_hashes.as_ref())
            .filter(|(v, h)| *v != version && verify_slot(&self.root, v, h));
        let _commit = lock_unpoisoned(&self.commit_lock);
        let mut next = lock_unpoisoned(&self.state).clone();
        // A concurrent rollback or even a reinstall of the same version wins.
        if !next
            .active_hashes
            .as_ref()
            .is_some_and(|h| Arc::ptr_eq(h, hashes))
        {
            return;
        }
        let fallback = fallback.filter(|(v, _)| next.last_good_bundle.as_ref() == Some(*v));
        next.active_bundle = fallback.map(|(v, _)| v.clone());
        next.active_hashes = fallback.map(|(_, h)| h.clone());
        next.good_hashes = next.active_hashes.clone();
        next.last_good_bundle = next.active_bundle.clone();
        next.active_confirmed = true;
        next.boot_attempts = 0;
        next.boot_generation = next.boot_generation.saturating_add(1).max(1);
        // Even on a read-only disk stop serving an inconsistent bundle in memory.
        let _ = self.persist(&next);
        *lock_unpoisoned(&self.state) = next;
    }
    pub fn lookup_asset(&self, rel: &str) -> Option<(Vec<u8>, String)> {
        self.resolve_asset(rel, || None)
    }
    pub fn resolve_document_index(
        &self,
        embedded: impl FnOnce() -> Option<(Vec<u8>, String)>,
    ) -> Option<(Vec<u8>, String, String, Option<String>)> {
        let mut embedded = Some(embedded);
        loop {
            let (slot, boot_token, active_ver, generation) = {
                let state = lock_unpoisoned(&self.state);
                (
                    state.active_bundle.clone().zip(state.active_hashes.clone()),
                    state.boot_token(),
                    state.active_bundle.clone(),
                    state.boot_generation,
                )
            };
            let Some((v, hashes)) = slot else {
                let (bytes, mime) = embedded.take()?()?;
                let (injected, was_injected) =
                    inject_boot_meta_tags_with_status(&bytes, &boot_token, active_ver.as_deref());
                let mut state = lock_unpoisoned(&self.state);
                if state.active_bundle.is_none() && state.boot_generation == generation {
                    state.served_boot_generation = generation;
                    if was_injected {
                        state.boot_token_injected_generation = generation;
                    }
                }
                return Some((injected, mime, boot_token, active_ver));
            };
            let Some(digest) = hashes.get("index.html") else {
                self.retire_corrupt(&v, &hashes);
                continue;
            };
            if let Some(bytes) = verified_asset(&self.root, &v, "index.html", digest) {
                let supports_boot_token = bundle_supports_boot_token(&self.root, &v, &hashes);
                let mut state = lock_unpoisoned(&self.state);
                if state
                    .active_hashes
                    .as_ref()
                    .is_some_and(|h| Arc::ptr_eq(h, &hashes))
                {
                    state.served_boot_generation = state.boot_generation;
                    let token = state.boot_token();
                    let active = state.active_bundle.clone();
                    let (injected, was_injected) =
                        inject_boot_meta_tags_with_status(&bytes, &token, active.as_deref());
                    if was_injected && supports_boot_token {
                        state.boot_token_injected_generation = state.boot_generation;
                    }
                    return Some((
                        injected,
                        crate::server::mime_type_for_path("index.html").into(),
                        token,
                        active,
                    ));
                }
            } else {
                self.retire_corrupt(&v, &hashes);
            }
        }
    }
    pub fn resolve_asset(
        &self,
        rel: &str,
        embedded: impl FnOnce() -> Option<(Vec<u8>, String)>,
    ) -> Option<(Vec<u8>, String)> {
        if rel.eq_ignore_ascii_case(BUNDLE_MANIFEST) {
            return None;
        }
        loop {
            let slot = {
                let state = lock_unpoisoned(&self.state);
                state.active_bundle.clone().zip(state.active_hashes.clone())
            };
            let Some((v, hashes)) = slot else {
                return embedded();
            };
            let digest = hashes.get(rel)?; // unrelated/old URL is an ordinary 404
            if let Some(bytes) = verified_asset(&self.root, &v, rel, digest) {
                if lock_unpoisoned(&self.state)
                    .active_hashes
                    .as_ref()
                    .is_some_and(|h| Arc::ptr_eq(h, &hashes))
                {
                    return Some((bytes, crate::server::mime_type_for_path(rel).into()));
                }
            } else {
                self.retire_corrupt(&v, &hashes);
            }
            // Existing documents must reload to switch versions. Never mix their assets.
            if rel != "index.html" {
                return None;
            }
        }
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

    fn clear_pending(&self) -> Result<(), String> {
        let _commit = lock_unpoisoned(&self.commit_lock);
        let mut state = lock_unpoisoned(&self.state).clone();
        if state.pending_bundle.is_some()
            || state.pending_notes.is_some()
            || state.pending_pub_date.is_some()
        {
            let mut next = state.clone();
            next.pending_bundle = None;
            next.pending_notes = None;
            next.pending_pub_date = None;
            self.persist(&next)?;
            state = next;
            *lock_unpoisoned(&self.state) = state.clone();
        }
        self.prune(&state);
        Ok(())
    }

    pub async fn check_and_stage(&self) -> Result<FrontendOtaCheckResult, String> {
        let _check = self.check_lock.lock().await;
        let source = self
            .source
            .as_ref()
            .ok_or("前端更新不可用，正在使用内置前端")?;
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
            self.clear_pending()?;
            return Ok(self.result("upToDate", None));
        }
        let m: Manifest =
            serde_json::from_slice(&bounded_response(response, 1 << 20).await?).map_err(message)?;
        let minimum = Version::parse(&m.min_shell_version).map_err(message)?;
        let effective_target = m
            .built_for_shell_version
            .as_deref()
            .map(Version::parse)
            .transpose()
            .map_err(message)?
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
        let early = if source.shell < minimum {
            Some("shellTooOld")
        } else if source.shell > effective_target {
            self.clear_pending()?;
            Some("upToDate")
        } else {
            let mut s = lock_unpoisoned(&self.state).clone();
            reject_downgrade(&s, &m.bundle_version)?;
            let v = Some(&m.bundle_version);
            if s.active_bundle.as_ref() == v && !slot_valid(&self.root, &m.bundle_version) {
                if let Some(hashes) = &s.active_hashes {
                    self.retire_corrupt(&m.bundle_version, hashes);
                    s = lock_unpoisoned(&self.state).clone();
                }
            }
            if s.active_bundle.as_ref() == v {
                self.clear_pending()?;
                Some("upToDate")
            } else if s.pending_bundle.as_ref() == v && slot_valid(&self.root, &m.bundle_version) {
                validate_signed_manifest(
                    &self.root.join("slots").join(&m.bundle_version),
                    &m,
                    &effective_target,
                )?;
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
        verify_signature(&bytes, &m.signature, &source.key, &m.bundle_version)?;
        let staging = Builder::new()
            .prefix(&format!("{}-", m.bundle_version))
            .tempdir_in(self.root.join("staging"))
            .map_err(message)?;
        extract_zip(&bytes, staging.path())?;
        validate_signed_manifest(staging.path(), &m, &effective_target)?;
        {
            let _commit = lock_unpoisoned(&self.commit_lock);
            let state = lock_unpoisoned(&self.state).clone();
            reject_downgrade(&state, &m.bundle_version)?;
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
            *lock_unpoisoned(&self.state) = next.clone();
            self.prune(&next);
        }
        Ok(self.result("readyToApply", Some(&m)))
    }

    pub fn apply_pending(&self) -> Result<FrontendOtaStatus, String> {
        // A check may withdraw or replace this slot while waiting for its manifest.
        let _check = self
            .check_lock
            .try_lock()
            .map_err(|_| "正在检查前端更新，请稍后重试")?;
        let state = lock_unpoisoned(&self.state).clone();
        if let Some(v) = &state.pending_bundle {
            let hashes = verified_inventory(&self.root, v).ok_or("待应用的前端包不可用")?;
            if state.failed_bundles.contains(v) {
                return Err("待应用的前端包不可用".into());
            }
            let _commit = lock_unpoisoned(&self.commit_lock);
            let mut next = lock_unpoisoned(&self.state).clone();
            next.promote(1, hashes);
            self.persist(&next)?;
            *lock_unpoisoned(&self.state) = next;
        }
        Ok(self.status())
    }

    pub fn confirm_boot_ok(
        &self,
        expected_boot_token: Option<&str>,
        expected_bundle_version: Option<&str>,
    ) -> Result<FrontendOtaStatus, String> {
        let _commit = lock_unpoisoned(&self.commit_lock);
        let state = lock_unpoisoned(&self.state).clone();
        if self.source.is_none() {
            return Ok(self.snapshot(&state));
        }
        let provided_token = expected_boot_token.map(str::trim).filter(|t| !t.is_empty());
        if let Some(token) = provided_token {
            let expected = state.boot_token();
            if token != expected {
                return Err(format!(
                    "前端启动令牌不匹配，已拒绝过旧确认（收到 {token}，当前 {expected}）"
                ));
            }
        }
        if let Some(bundle_version) = expected_bundle_version {
            let expected = bundle_version.trim();
            let current = state.active_bundle.as_deref().unwrap_or("");
            if expected != current {
                return Err(format!(
                    "前端包版本不匹配，已拒绝过旧确认（收到 {expected}，当前 {current}）"
                ));
            }
        }
        if !state.active_confirmed && state.served_boot_generation != state.boot_generation {
            return Err("新版本前端尚未加载完成，已拒绝过早确认".into());
        }
        if !state.active_confirmed
            && state.boot_token_injected_generation == state.boot_generation
            && provided_token.is_none()
        {
            return Err("缺少前端启动令牌，已拒绝未绑定确认".into());
        }
        let mut next = state.clone();
        next.active_confirmed = true;
        next.boot_attempts = 0;
        next.last_good_bundle = next.active_bundle.clone();
        next.good_hashes = next.active_hashes.clone();
        self.persist(&next)?;
        *lock_unpoisoned(&self.state) = next.clone();
        self.prune(&next);
        Ok(self.snapshot(&next))
    }
}

fn inject_boot_meta_tags_with_status(
    html_bytes: &[u8],
    boot_token: &str,
    bundle_version: Option<&str>,
) -> (Vec<u8>, bool) {
    let Ok(html) = std::str::from_utf8(html_bytes) else {
        return (html_bytes.to_vec(), false);
    };
    let safe_token: String = boot_token
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '+' | '-'))
        .collect();
    if safe_token.is_empty() {
        return (html_bytes.to_vec(), false);
    }
    let lower = html.to_ascii_lowercase();
    if lower.contains("name=\"hsb-ota-boot\"") {
        return (html_bytes.to_vec(), true);
    }
    let Some(head_start) = lower.find("<head") else {
        return (html_bytes.to_vec(), false);
    };
    let Some(rel_close) = html[head_start..].find('>') else {
        return (html_bytes.to_vec(), false);
    };
    let insert_at = head_start + rel_close + 1;
    let safe_ver: String = bundle_version
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
        .collect();
    let meta = format!(
        "<meta name=\"hsb-ota-boot\" content=\"{safe_token}\" /><meta name=\"hsb-ota-bundle\" content=\"{safe_ver}\" />"
    );
    let mut out = String::with_capacity(html.len() + meta.len());
    out.push_str(&html[..insert_at]);
    out.push_str(&meta);
    out.push_str(&html[insert_at..]);
    (out.into_bytes(), true)
}

pub fn inject_boot_meta_tags(
    html_bytes: &[u8],
    boot_token: &str,
    bundle_version: Option<&str>,
) -> Vec<u8> {
    inject_boot_meta_tags_with_status(html_bytes, boot_token, bundle_version).0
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

    // Offline fixtures signed with a disposable Tauri CLI key (--app-version).
    const KEY: &str = "untrusted comment: minisign public key: 9048EB7FD0FDDBE1\nRWTh2/3Qf+tIkJ1B++QqDjTwynzKkzxyE0AYB78o8A8eRUAkkRYXdJh6";
    const ARCHIVE: &str = "UEsDBBQAAAAIAKoQj125+otbBQAAAAMAAAAKAAAAaW5kZXguaHRtbPMPcQQAUEsDBBQAAAAIAKoQj11nJ8N0SQAAAGwAAAAWAAAALmhzYi1vdGEtbWFuaWZlc3QuanNvbqtWys7MS1GyUlBKK8rPK0nNS9HNL0lU0lFQSirNS8lJDUstKs7MzwMpSDIECedm5gVnpObkIEkY6hnqGUC0ZOaUuOUXYVdQCwBQSwECFAAUAAAACACqEI9dufqLWwUAAAADAAAACgAAAAAAAAAAAAAAgAEAAAAAaW5kZXguaHRtbFBLAQIUABQAAAAIAKoQj11nJ8N0SQAAAGwAAAAWAAAAAAAAAAAAAACAAS0AAAAuaHNiLW90YS1tYW5pZmVzdC5qc29uUEsFBgAAAAACAAIAfAAAAKoAAAAAAA==";
    const SIG: &str = "untrusted comment: signature from tauri secret key\nRUTh2/3Qf+tIkEiRtqL7DHDTFBFpUF9SDBJDSlyFKegCQEVaTgV0JMqQqiyhmsmpxDj3f70P8DQ3MrlKiYwI6KlRdOLsnhTCSAE=\ntrusted comment: timestamp:1797271521\tfile:frontend.zip\tversion:b1\nEPoKVOfnZd+6p13Hi2wXf5s/R3rE1m0zhTRH9xq1Evx/Q1x9WIRxG63xA7WxwvrmljzL24WdVJ5Bs8RLdX9eDA==";
    const CANDIDATE_ARCHIVE: &str = "UEsDBBQAAAAIAKoQj125+otbBQAAAAMAAAAKAAAAaW5kZXguaHRtbPMPcQQAUEsDBBQAAAAIAKoQj13jBCLgUwAAAHMAAAAWAAAALmhzYi1vdGEtbWFuaWZlc3QuanNvbqtWys7MS1GyUlBKK8rPK0nNS9HNL0lU0lFQSirNS8lJDUstKs7MzwMpSE7MS8lMSSxJBcnmZuYFZ6Tm5CDJG+oZ6BlAdGbmlLjlF2EqMAIqqAUAUEsBAhQAFAAAAAgAqhCPXbn6i1sFAAAAAwAAAAoAAAAAAAAAAAAAAIABAAAAAGluZGV4Lmh0bWxQSwECFAAUAAAACACqEI9d4wQi4FMAAABzAAAAFgAAAAAAAAAAAAAAgAEtAAAALmhzYi1vdGEtbWFuaWZlc3QuanNvblBLBQYAAAAAAgACAHwAAAC0AAAAAAA=";
    const CANDIDATE_SIG: &str = "untrusted comment: signature from tauri secret key\nRUTh2/3Qf+tIkH9w/V+PpYjZPlACvzcNAi+rRuRH7I5EgRn5UVmSBZkOf5JqpBYb1u+RHspk3EtDKFUo7aMjxBFKj7wltodylwE=\ntrusted comment: timestamp:1797271522\tfile:frontend.zip\tversion:candidate\n2EkIb/InOZJKAzFDMdZcMWzOH5w89FgdeeoYFknrRE+4vMH+N4aez4so2dW+GcXxJ1MaKraWTCVML91FLaf4Ag==";
    const MISSING_ARCHIVE: &str = "UEsDBBQAAAAIAKsQj125+otbBQAAAAMAAAAKAAAAaW5kZXguaHRtbPMPcQQAUEsBAhQAFAAAAAgAqxCPXbn6i1sFAAAAAwAAAAoAAAAAAAAAAAAAAIABAAAAAGluZGV4Lmh0bWxQSwUGAAAAAAEAAQA4AAAALQAAAAAA";
    const MISSING_SIG: &str = "untrusted comment: signature from tauri secret key\nRUTh2/3Qf+tIkBYlmUh56+vA9lwjQoXZGVS8c3oxP/vCcDLFuUfVTAbKuXIPv7XCQEay9qvrobjSJLAoBcujNfJJTelnNiUmYQU=\ntrusted comment: timestamp:1797271522\tfile:frontend.zip\tversion:b1\nW3q0O1Ma9/J/99j+n3dHADXtNupVjXDtq1TorFkjWISuWZoph5zB/vzxApRNrAlEBhfvfkw1BlVIQXIT4J2jAg==";
    const WRONG_ARCHIVE: &str = "UEsDBBQAAAAIAKsQj125+otbBQAAAAMAAAAKAAAAaW5kZXguaHRtbPMPcQQAUEsDBBQAAAAIAKsQj11eKAOXQAAAAGUAAAAWAAAALmhzYi1vdGEtbWFuaWZlc3QuanNvbqtWys7MS1GyUlAqzkjNyVHSUVBKKs1LyUkNSy0qzszPA8kkGYKEczPzgkFKkCQM9Qz1DCBaMnNK3PKLsCuoBQBQSwECFAAUAAAACACrEI9dufqLWwUAAAADAAAACgAAAAAAAAAAAAAAgAEAAAAAaW5kZXguaHRtbFBLAQIUABQAAAAIAKsQj11eKAOXQAAAAGUAAAAWAAAAAAAAAAAAAACAAS0AAAAuaHNiLW90YS1tYW5pZmVzdC5qc29uUEsFBgAAAAACAAIAfAAAAKEAAAAAAA==";
    const WRONG_SIG: &str = "untrusted comment: signature from tauri secret key\nRUTh2/3Qf+tIkGhzvv6D8iW+J8tlDrvlcBJPQgmCqbga01vsNLFOvzMu+2zkojdf8RN/TuVDi6yFj7TWvmi25TzYSRWEg4OqEQU=\ntrusted comment: timestamp:1797271522\tfile:frontend.zip\tversion:b1\nYG5/KXw+8etLA278OKqfTC3y2y/hdoK9K52dkpC9OQkSPTX1XmVMjCIQ5VLAElxte9nBIbXfrePdlEQMrpDhAQ==";

    fn open(root: &Path, shell: &str) -> FrontendOtaManager {
        FrontendOtaManager::open_enabled(root, shell, "http://127.0.0.1", KEY).unwrap()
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
    fn slot_inventory_is_cached_but_asset_contents_are_reverified() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("new"), None, Some("old"));
        let ota = open(dir.path(), "1.1.0");
        assert_eq!(ota.lookup_asset("index.html").unwrap().0, b"new");
        for slot in ["new", "old"] {
            fs::remove_file(ota.root.join("slots").join(slot).join(INVENTORY)).unwrap();
        }
        assert_eq!(ota.lookup_asset("index.html").unwrap().0, b"new");
        fs::write(ota.root.join("slots/new/index.html"), b"bad").unwrap();
        assert_eq!(ota.lookup_asset("index.html").unwrap().0, b"old");
    }

    #[test]
    fn disk_verification_allows_concurrent_state_access() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("new"), None, None);
        let ota = Arc::new(open(dir.path(), "1.1.0"));
        let other = ota.clone();
        ON_VERIFY.set(Some(Box::new(move || {
            std::thread::spawn(move || {
                assert!(
                    other.state.try_lock().is_ok(),
                    "state locked during asset IO"
                );
            })
            .join()
            .unwrap();
        })));
        assert_eq!(ota.lookup_asset("index.html").unwrap().0, b"new");
        assert!(ON_VERIFY.take().is_none());
    }

    #[test]
    #[cfg(debug_assertions)]
    fn batch4_debug_boot_leaves_shared_state_untouched_unless_enabled() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("good"), Some("candidate"), Some("good"));
        let path = dir.path().join("web-bundles/state.json");
        let before = fs::read(&path).unwrap();
        let ota = FrontendOtaManager::new(dir.path(), "1.1.0", "http://127.0.0.1", KEY).unwrap();
        if std::env::var("HSB_ENABLE_DEV_OTA").as_deref() == Ok("1") {
            assert_eq!(
                ota.status().active_bundle_version.as_deref(),
                Some("candidate")
            );
            assert!(!ota.status().boot_confirmed);
            return;
        }
        assert_eq!(fs::read(&path).unwrap(), before);
        ota.apply_pending().unwrap();
        ota.confirm_boot_ok(None, None).unwrap();
        assert!(!ota.has_active_bundle());
        assert_eq!(fs::read(path).unwrap(), before);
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
                .confirm_boot_ok(None, None)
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
    fn bundle_order_compares_each_decimal_run_without_overflow() {
        for (old, new) in [
            ("web-20261215.1", "web-20261215.2"),
            ("web-20261215.2", "web-20261215.10"),
            ("web-9.100", "web-10.1"),
            ("b999999999999999999999", "b1000000000000000000000"),
        ] {
            assert!(compare_bundle_versions(old, new).is_lt());
            assert!(compare_bundle_versions(new, old).is_gt());
        }
        assert!(compare_bundle_versions("web-01", "web-1").is_eq());
        assert!(compare_bundle_versions("web-001", "web-1a").is_lt());
        assert!(compare_bundle_versions("web-1a", "web-001").is_gt());
        assert!(compare_bundle_versions("web-001", "web-01a").is_lt());
        assert!(compare_bundle_versions("web-001", "web-1").is_eq());
        assert!(compare_bundle_versions("2026.12.25-1", "2026.12.25-10").is_lt());
        let mut st = BundleState::embedded("1.1.0");
        st.active_bundle = Some("web-001".into());
        assert!(reject_downgrade(&st, "web-1a").is_ok());
        assert!(reject_downgrade(&st, "web-1").is_err());
        st.active_bundle = Some("web-1a".into());
        assert!(reject_downgrade(&st, "web-001").is_err());
    }

    #[test]
    fn verifies_raw_and_wrapped_signatures_and_rejects_changed_bytes() {
        let bytes = STANDARD.decode(ARCHIVE).unwrap();
        for sig in [SIG.to_owned(), STANDARD.encode(SIG)] {
            assert!(verify_signature(&bytes, &sig, &STANDARD.encode(KEY), "b1").is_ok());
            assert!(verify_signature(b"changed", &sig, KEY, "b1").is_err());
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
        let ota = FrontendOtaManager::open_enabled(dir.path(), "1.1.0", &origin, KEY).unwrap();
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
    async fn signed_ota_rejects_relabelled_missing_mismatched_and_older_bundles() {
        use axum::{routing::get, Json, Router};
        let mut failures = Vec::new();
        for (archive, signature, version, minimum, target, active, good, reason) in [
            (ARCHIVE, SIG, "b2", "1.1.0", "1.1.0", None, None, "签名版本"),
            (
                MISSING_ARCHIVE,
                MISSING_SIG,
                "b1",
                "1.1.0",
                "1.1.0",
                None,
                None,
                "包内清单",
            ),
            (
                WRONG_ARCHIVE,
                WRONG_SIG,
                "b1",
                "1.1.0",
                "1.1.0",
                None,
                None,
                "包内清单",
            ),
            (ARCHIVE, SIG, "b1", "1.0.0", "1.1.0", None, None, "包内清单"),
            (ARCHIVE, SIG, "b1", "1.1.0", "1.2.0", None, None, "包内清单"),
            (
                ARCHIVE,
                SIG,
                "web-20261215.2",
                "1.1.0",
                "1.1.0",
                Some("web-20261215.10"),
                None,
                "降级",
            ),
            (
                ARCHIVE,
                SIG,
                "web-20261215.1",
                "1.1.0",
                "1.1.0",
                Some("b1"),
                Some("web-20261215.2"),
                "降级",
            ),
        ] {
            let dir = tempdir().unwrap();
            if active.is_some() {
                seed(dir.path(), active, None, good);
            }
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let bytes = STANDARD.decode(archive).unwrap();
            let manifest = serde_json::json!({"bundleVersion":version,"minShellVersion":minimum,
                "builtForShellVersion":target, "pubDate":"2026-12-01","notes":"","filename":"HitsoundBox-frontend_b1.zip",
                "size":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes)),"signature":signature,
                "url":format!("{origin}/zip")});
            let app = Router::new()
                .route(
                    "/api/desktop/frontend/latest.json",
                    get(move || async { Json(manifest) }),
                )
                .route("/zip", get(move || async move { bytes }));
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let ota = FrontendOtaManager::open_enabled(dir.path(), "1.1.0", &origin, KEY).unwrap();
            let error = ota.check_and_stage().await.err();
            if !error.as_ref().is_some_and(|e| e.contains(reason))
                || ota.status().pending_bundle_version.is_some()
            {
                failures.push((version, reason, error));
            }
            server.abort();
        }
        assert!(failures.is_empty(), "{failures:?}");
    }

    #[tokio::test]
    async fn withdrawal_clears_only_pending_and_transport_errors_keep_it_applicable() {
        use axum::{http::StatusCode, routing::get, Json, Router};
        use std::sync::{Arc, RwLock};

        let dir = tempdir().unwrap();
        seed(dir.path(), Some("active"), None, Some("active"));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let bytes = STANDARD.decode(CANDIDATE_ARCHIVE).unwrap();
        let manifest = serde_json::json!({
            "bundleVersion":"candidate", "minShellVersion":"1.0.0", "builtForShellVersion":"1.2.0",
            "pubDate":"2026-12-08T00:00:00Z","notes":"notes","filename":"HitsoundBox-frontend_candidate.zip",
            "size":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes)),"signature":CANDIDATE_SIG,
            "url":format!("{origin}/zip")
        });
        let reply = Arc::new(RwLock::new((StatusCode::OK, manifest.clone())));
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
        let ota = FrontendOtaManager::open_enabled(dir.path(), "1.1.0", &origin, KEY).unwrap();
        // Stage the signed candidate first. Startup would promote a pre-seeded pending slot.
        assert_eq!(ota.check_and_stage().await.unwrap().status, "readyToApply");
        let mut older = manifest.clone();
        older["bundleVersion"] = "a-prior".into();
        *reply.write().unwrap() = (StatusCode::OK, older.clone());
        let error = ota.check_and_stage().await.err().unwrap();
        assert!(error.contains("拒绝前端包降级"));
        assert_eq!(
            ota.status().pending_bundle_version.as_deref(),
            Some("candidate")
        );
        older["builtForShellVersion"] = "1.0.9".into();

        let mut old_target = manifest.clone();
        old_target["builtForShellVersion"] = "1.0.9".into();
        let mut legacy = manifest.clone();
        legacy
            .as_object_mut()
            .unwrap()
            .remove("builtForShellVersion");
        let mut active = manifest.clone();
        active["bundleVersion"] = "active".into();
        for withdrawal in [
            (StatusCode::OK, older),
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
            assert_eq!(
                ota.status().pending_bundle_version.as_deref(),
                Some("candidate")
            );
            assert!(ota.root.join("slots/candidate/index.html").is_file());
            fs::remove_dir(&path).unwrap();
            fs::rename(backup, path).unwrap();
            let result = ota.check_and_stage().await.unwrap();
            assert_eq!(result.status, "upToDate");
            assert!(result.ota_status.pending_bundle_version.is_none());
            let disk: BundleState =
                serde_json::from_slice(&fs::read(ota.root.join("state.json")).unwrap()).unwrap();
            assert!(
                disk.pending_bundle.is_none()
                    && disk.pending_notes.is_none()
                    && disk.pending_pub_date.is_none()
            );
            assert_eq!(disk.active_bundle.as_deref(), Some("active"));
            assert_eq!(disk.last_good_bundle.as_deref(), Some("active"));
            assert!(ota.root.join("slots/active/index.html").is_file());
            assert!(!ota.root.join("slots/candidate").exists());
            assert_eq!(
                open(dir.path(), "1.1.0")
                    .status()
                    .active_bundle_version
                    .as_deref(),
                Some("active")
            );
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
        assert_eq!(
            ota.apply_pending()
                .unwrap()
                .active_bundle_version
                .as_deref(),
            Some("candidate")
        );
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
        let ota = FrontendOtaManager::open_enabled(dir.path(), "1.1.0", &origin, KEY).unwrap();
        let (a, b) = tokio::join!(ota.check_and_stage(), ota.check_and_stage());
        assert_eq!(a.unwrap().status, "readyToApply");
        assert_eq!(b.unwrap().status, "readyToApply");
        assert_eq!(downloads.load(Ordering::SeqCst), 1);
        assert!(!ota.has_active_bundle());
        // Force the atomic destination replacement to fail and check that retry is safe.
        let (checked, applied) =
            tokio::join!(biased; ota.check_and_stage(), async { ota.apply_pending() });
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
        assert!(ota.lookup_asset(".hsb-ota-manifest.json").is_none());
        let (index_bytes, _, token, active_ver) = ota.resolve_document_index(|| None).unwrap();
        assert_eq!(index_bytes, b"OTA");
        assert_eq!(active_ver.as_deref(), Some("b1"));
        assert_eq!(ota.check_and_stage().await.unwrap().status, "upToDate");
        assert!(
            ota.confirm_boot_ok(Some(&token), active_ver.as_deref())
                .unwrap()
                .boot_confirmed
        );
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
            let alias =
                FrontendOtaManager::open_enabled(other.path(), "1.1.0", &origin, KEY).unwrap();
            assert!(
                alias.check_and_stage().await.is_err(),
                "a case alias must not replace the live slot"
            );
            assert_eq!(alias.lookup_asset("index.html").unwrap().0, b"B1");
        }
        server.abort();
    }

    #[test]
    fn stale_page_confirm_after_apply_pending_is_rejected_and_preserves_rollback_slot() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("v1"), None, Some("v1"));

        let ota = open(dir.path(), "1.1.0");
        let (_, _, v1_token, v1_ver) = ota.resolve_document_index(|| None).unwrap();
        assert_eq!(v1_ver.as_deref(), Some("v1"));

        // Stage pending v2 slot on disk (as check_and_stage would) and promote while v1 is still open.
        let v2_slot = dir.path().join("web-bundles/slots/v2");
        fs::create_dir_all(&v2_slot).unwrap();
        fs::write(
            v2_slot.join("index.html"),
            b"<html><head></head><body>v2</body></html>",
        )
        .unwrap();
        fs::write(
            v2_slot.join(INVENTORY),
            serde_json::json!({
                "index.html": format!("{:x}", Sha256::digest(b"<html><head></head><body>v2</body></html>"))
            })
            .to_string(),
        )
        .unwrap();
        {
            let mut st = lock_unpoisoned(&ota.state);
            st.pending_bundle = Some("v2".into());
        }
        let applied = ota.apply_pending().unwrap();
        assert_eq!(applied.active_bundle_version.as_deref(), Some("v2"));
        assert!(!applied.boot_confirmed);
        assert_ne!(applied.boot_token, v1_token);

        // 1. Delayed v1 confirmation with old boot token MUST be rejected and MUST NOT prune v1.
        assert!(ota.confirm_boot_ok(Some(&v1_token), Some("v1")).is_err());
        assert!(!ota.status().boot_confirmed);
        assert_eq!(ota.status().last_good_bundle_version.as_deref(), Some("v1"));
        assert!(dir.path().join("web-bundles/slots/v1/index.html").is_file());

        // 2. Unbound legacy confirmation before v2 index.html has ever been served MUST also be rejected.
        assert!(ota.confirm_boot_ok(None, None).is_err());
        assert!(!ota.status().boot_confirmed);
        assert!(dir.path().join("web-bundles/slots/v1/index.html").is_file());

        // 3. Even after v2 index.html is served, delayed v1 token MUST still be rejected.
        let (v2_html, _, v2_token, v2_ver) = ota.resolve_document_index(|| None).unwrap();
        assert_eq!(v2_ver.as_deref(), Some("v2"));
        let injected = inject_boot_meta_tags(&v2_html, &v2_token, v2_ver.as_deref());
        let injected_str = String::from_utf8(injected).unwrap();
        assert!(injected_str.contains(&format!("content=\"{v2_token}\"")));
        assert!(injected_str.contains("name=\"hsb-ota-bundle\" content=\"v2\""));
        assert!(ota.confirm_boot_ok(Some(&v1_token), Some("v1")).is_err());
        assert!(dir.path().join("web-bundles/slots/v1/index.html").is_file());

        // 4. Genuine confirmation from v2 succeeds, marks confirmed, and prunes old v1 slot.
        let confirmed = ota.confirm_boot_ok(Some(&v2_token), Some("v2")).unwrap();
        assert!(confirmed.boot_confirmed);
        assert_eq!(confirmed.last_good_bundle_version.as_deref(), Some("v2"));
        assert!(!dir.path().join("web-bundles/slots/v1").exists());
    }

    #[test]
    fn argless_confirm_after_serving_token_injected_v2_is_rejected_and_preserves_v1() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("v1"), None, Some("v1"));

        let ota = open(dir.path(), "1.1.0");
        let _ = ota.resolve_document_index(|| None).unwrap();

        let v2_html = b"<html><head><title>v2</title></head><body>v2</body></html>";
        let v2_manifest = br#"{"kind":"frontend-ota","bundleVersion":"v2","minShellVersion":"1.1.0","builtForShellVersion":"1.1.0","bootTokenProtocol":1}"#;
        let v2_slot = dir.path().join("web-bundles/slots/v2");
        fs::create_dir_all(&v2_slot).unwrap();
        fs::write(v2_slot.join("index.html"), v2_html).unwrap();
        fs::write(v2_slot.join(BUNDLE_MANIFEST), v2_manifest).unwrap();
        fs::write(
            v2_slot.join(INVENTORY),
            serde_json::json!({
                "index.html": format!("{:x}", Sha256::digest(v2_html)),
                BUNDLE_MANIFEST: format!("{:x}", Sha256::digest(v2_manifest)),
            })
            .to_string(),
        )
        .unwrap();
        {
            let mut st = lock_unpoisoned(&ota.state);
            st.pending_bundle = Some("v2".into());
        }

        let applied = ota.apply_pending().unwrap();
        assert_eq!(applied.active_bundle_version.as_deref(), Some("v2"));
        assert!(!applied.boot_confirmed);

        // Serve v2 index.html (marks served_boot_generation and injects boot token).
        let (served_html, _, v2_token, v2_ver) = ota.resolve_document_index(|| None).unwrap();
        assert_eq!(v2_ver.as_deref(), Some("v2"));
        let served_str = String::from_utf8(served_html).unwrap();
        assert!(served_str.contains(&format!("name=\"hsb-ota-boot\" content=\"{v2_token}\"")));

        // Stale arg-less confirm_boot_ok(None, None) MUST fail and keep v2 unconfirmed + v1 intact.
        assert!(ota.confirm_boot_ok(None, None).is_err());
        assert!(ota.confirm_boot_ok(Some(""), Some("v2")).is_err());
        assert!(ota.confirm_boot_ok(None, Some("v2")).is_err());
        assert!(!ota.status().boot_confirmed);
        assert_eq!(ota.status().last_good_bundle_version.as_deref(), Some("v1"));
        assert!(dir.path().join("web-bundles/slots/v1/index.html").is_file());

        // Matching boot token + bundle version confirms v2 and prunes v1.
        let confirmed = ota.confirm_boot_ok(Some(&v2_token), Some("v2")).unwrap();
        assert!(confirmed.boot_confirmed);
        assert_eq!(confirmed.last_good_bundle_version.as_deref(), Some("v2"));
        assert!(!dir.path().join("web-bundles/slots/v1").exists());
    }

    #[test]
    fn legacy_bundle_without_injected_boot_token_still_allows_argless_confirm_only_after_serving() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("v1"), None, Some("v1"));

        let ota = open(dir.path(), "1.1.0");
        let legacy_html = b"legacy-bundle-without-head-tag";
        let v2_slot = dir.path().join("web-bundles/slots/v2");
        fs::create_dir_all(&v2_slot).unwrap();
        fs::write(v2_slot.join("index.html"), legacy_html).unwrap();
        fs::write(
            v2_slot.join(INVENTORY),
            serde_json::json!({
                "index.html": format!("{:x}", Sha256::digest(legacy_html))
            })
            .to_string(),
        )
        .unwrap();
        {
            let mut st = lock_unpoisoned(&ota.state);
            st.pending_bundle = Some("v2".into());
        }
        ota.apply_pending().unwrap();

        // Before serving v2 index.html, arg-less confirm MUST fail.
        assert!(ota.confirm_boot_ok(None, None).is_err());

        // Serving <head>-less legacy index.html cannot inject boot token.
        let (served_html, _, _, _) = ota.resolve_document_index(|| None).unwrap();
        assert_eq!(served_html, legacy_html);

        // Arg-less legacy confirm succeeds once served when no boot token was injected.
        let confirmed = ota.confirm_boot_ok(None, None).unwrap();
        assert!(confirmed.boot_confirmed);
        assert_eq!(confirmed.last_good_bundle_version.as_deref(), Some("v2"));
    }

    #[test]
    fn legacy_bundle_with_head_but_no_protocol_flag_allows_argless_confirm_after_serving() {
        let dir = tempdir().unwrap();
        seed(dir.path(), Some("v1"), None, Some("v1"));

        let ota = open(dir.path(), "1.1.0");
        let legacy_html = b"<html><head><title>legacy</title></head><body>legacy</body></html>";
        let legacy_manifest =
            br#"{"kind":"frontend-ota","bundleVersion":"v2","minShellVersion":"1.1.0"}"#;
        let v2_slot = dir.path().join("web-bundles/slots/v2");
        fs::create_dir_all(&v2_slot).unwrap();
        fs::write(v2_slot.join("index.html"), legacy_html).unwrap();
        fs::write(v2_slot.join(BUNDLE_MANIFEST), legacy_manifest).unwrap();
        fs::write(
            v2_slot.join(INVENTORY),
            serde_json::json!({
                "index.html": format!("{:x}", Sha256::digest(legacy_html)),
                BUNDLE_MANIFEST: format!("{:x}", Sha256::digest(legacy_manifest)),
            })
            .to_string(),
        )
        .unwrap();
        {
            let mut st = lock_unpoisoned(&ota.state);
            st.pending_bundle = Some("v2".into());
        }
        ota.apply_pending().unwrap();

        // Before serving v2 index.html, arg-less confirm MUST still fail.
        assert!(ota.confirm_boot_ok(None, None).is_err());

        // Serving legacy HTML with <head> injects meta tag harmlessly, but does NOT require boot token
        // because the embedded manifest lacks bootTokenProtocol >= 1.
        let (served_html, _, v2_token, _) = ota.resolve_document_index(|| None).unwrap();
        assert!(String::from_utf8(served_html)
            .unwrap()
            .contains(&format!("content=\"{v2_token}\"")));

        let confirmed = ota.confirm_boot_ok(None, None).unwrap();
        assert!(confirmed.boot_confirmed);
        assert_eq!(confirmed.last_good_bundle_version.as_deref(), Some("v2"));
    }
}
