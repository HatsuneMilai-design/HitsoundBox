use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};

use crate::user_sound_download::{
    sanitize_path_segment, sanitize_relative_path_under_user, validate_and_resolve_dest,
    validate_local_sound_url, UserSoundDownloadItem,
};

const CACHE_VERSION: u32 = 1;
static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalSoundUrlEntry {
    pub rel_path: String,
    pub size: u64,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub visibility: Option<String>,
    #[serde(default)]
    pub owner_id: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedUserCatalog {
    pub user_key: String,
    pub username: String,
    pub folder_name: String,
    pub updated_at: u64,
    pub matched_files: usize,
    pub libraries: Vec<serde_json::Value>,
    pub files_by_library: HashMap<String, Vec<serde_json::Value>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSoundCacheFile {
    pub version: u32,
    #[serde(default)]
    pub urls: HashMap<String, LocalSoundUrlEntry>,
    #[serde(default)]
    pub catalogs: HashMap<String, CachedUserCatalog>,
}

impl Default for LocalSoundCacheFile {
    fn default() -> Self {
        Self {
            version: CACHE_VERSION,
            urls: HashMap::new(),
            catalogs: HashMap::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSoundCacheStateResponse {
    pub existing_folders: Vec<String>,
    pub cached_users: HashMap<String, CachedUserCatalog>,
    pub total_indexed_urls: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileLocalUserSoundsRequest {
    pub user_key: String,
    pub username: String,
    pub libraries: Vec<serde_json::Value>,
    pub files_by_library: HashMap<String, Vec<serde_json::Value>>,
    pub items: Vec<UserSoundDownloadItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileLocalUserSoundsResult {
    pub user_key: String,
    pub folder_name: String,
    pub matched_files: usize,
    pub total_items: usize,
    pub catalog: Option<CachedUserCatalog>,
}

pub fn normalize_sound_url_key(raw_url: &str) -> Option<String> {
    let path_only = raw_url.split('?').next().unwrap_or(raw_url);
    if path_only.is_empty()
        || path_only.contains('\0')
        || path_only.contains('\\')
        || path_only.contains("://")
    {
        return None;
    }
    let decoded = percent_decode_str(path_only)
        .decode_utf8_lossy()
        .into_owned();
    if decoded.is_empty()
        || decoded.contains('\0')
        || decoded.contains('\\')
        || decoded.contains("://")
        || decoded.chars().any(|c| (c as u32) < 0x20 || c == '\x7f')
    {
        return None;
    }
    let allowed = decoded.starts_with("/community/")
        || decoded.starts_with("/sounds/")
        || decoded.starts_with("/sounds-extra/");
    if !allowed {
        return None;
    }
    if decoded.split('/').any(|seg| seg == "." || seg == "..") {
        return None;
    }
    Some(decoded)
}

pub fn is_library_allowed_for_user(
    visibility: Option<&str>,
    owner_id: Option<i64>,
    current_user_id: Option<i64>,
) -> bool {
    visibility == Some("public") || (current_user_id.is_some() && owner_id == current_user_id)
}
pub fn parse_community_library_id(url_key: &str) -> Option<i64> {
    let (id, _) = url_key.strip_prefix("/community/")?.split_once('/')?;
    id.parse().ok()
}
fn library_access(lib: &serde_json::Value) -> (Option<&str>, Option<i64>) {
    // An owner can download unreviewed and hidden libraries. A public flag alone
    // is not evidence that a guest should see the files after an account switch.
    let public = lib["visibility"] == "public"
        && lib["status"] == "visible"
        && (lib["is_system"] == 1
            || lib["is_system"] == true
            || matches!(
                lib["verification_status"].as_str(),
                Some("approved" | "verified")
            ));
    (
        Some(if public { "public" } else { "private" }),
        lib.get("owner_id")
            .or_else(|| lib.get("ownerId"))
            .and_then(|v| v.as_i64()),
    )
}

fn cached_access_allowed(
    entry: &LocalSoundUrlEntry,
    catalog: (Option<&str>, Option<i64>),
    current_user_id: Option<i64>,
) -> bool {
    // Until reconciliation supplies review evidence, a bare URL mapping
    // (including legacy mappings) grants no access to guests. A private
    // download also overrides a previously public catalog during that gap.
    let visibility = if entry.visibility.as_deref() == Some("private") {
        Some("private")
    } else {
        catalog.0
    };
    let owner = if catalog.0.is_some() {
        catalog.1
    } else {
        entry.owner_id
    };
    is_library_allowed_for_user(visibility, owner, current_user_id)
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_symlink_or_reparse(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => link_metadata(&meta),
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    }
}

fn link_metadata(meta: &fs::Metadata) -> bool {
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

fn verified_file_size(dest: &Path, expected: u64, digest: Option<&str>) -> Option<u64> {
    check_file(dest, expected, digest).ok().flatten()
}

// None is a definite mismatch; errors (including Windows sharing violations)
// leave the durable mapping intact and suppress serving until verification succeeds.
fn check_file(dest: &Path, expected: u64, digest: Option<&str>) -> std::io::Result<Option<u64>> {
    open_verified(dest, expected, digest, None)?
        .map(|f| f.metadata().map(|m| m.len()))
        .transpose()
}

type FileStamp = (u64, u64, i64, i64, u64);
type VerifiedDigests = Mutex<HashMap<PathBuf, (FileStamp, String)>>;

// ChangeTime is the filesystem change stamp, distinct from the caller-settable last write time.
// Unknown identities/filesystems simply fall back to full verification.
#[cfg(windows)]
fn file_stamp(file: &fs::File, len: u64) -> Option<FileStamp> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileBasicInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_BASIC_INFO,
    };
    unsafe {
        let h = file.as_raw_handle();
        let mut id: BY_HANDLE_FILE_INFORMATION = std::mem::zeroed();
        let mut basic: FILE_BASIC_INFO = std::mem::zeroed();
        if GetFileInformationByHandle(h, &mut id) == 0
            || GetFileInformationByHandleEx(
                h,
                FileBasicInfo,
                (&mut basic as *mut FILE_BASIC_INFO).cast(),
                std::mem::size_of_val(&basic) as u32,
            ) == 0
            || basic.ChangeTime == 0
            || id.dwVolumeSerialNumber == 0
            || (id.nFileIndexHigh == 0 && id.nFileIndexLow == 0)
        {
            return None;
        }
        Some((
            id.dwVolumeSerialNumber as u64,
            (id.nFileIndexHigh as u64) << 32 | id.nFileIndexLow as u64,
            basic.ChangeTime,
            basic.LastWriteTime,
            len,
        ))
    }
}
#[cfg(not(windows))]
fn file_stamp(_: &fs::File, _: u64) -> Option<FileStamp> {
    None
}

fn open_verified(
    dest: &Path,
    expected: u64,
    digest: Option<&str>,
    memo: Option<&VerifiedDigests>,
) -> std::io::Result<Option<fs::File>> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek};
    if link_metadata(&fs::symlink_metadata(dest)?) {
        return Ok(None);
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    // Keep this exact verified handle through delivery. Prevent concurrent writes, allow rename/delete.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
        };
        options
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let mut file = options.open(dest)?;
    let meta = file.metadata()?;
    const LIMIT: u64 = 64 * 1024 * 1024;
    if link_metadata(&meta)
        || !meta.is_file()
        || meta.len() == 0
        || meta.len() > LIMIT
        || (expected != 0 && meta.len() != expected)
    {
        return Ok(None);
    }
    if let Some(digest) = digest.filter(|s| !s.is_empty()) {
        if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Ok(None);
        }
        let stamp = memo.and_then(|_| file_stamp(&file, meta.len()));
        if let (Some(memo), Some(stamp)) = (memo, stamp) {
            if memo.lock().ok().is_some_and(|m| {
                m.get(dest)
                    .is_some_and(|(old, hash)| *old == stamp && hash.eq_ignore_ascii_case(digest))
            }) {
                return Ok(Some(file));
            }
        }
        let mut hash = Sha256::new();
        let n = std::io::copy(&mut (&mut file).take(LIMIT + 1), &mut hash)?;
        if n != meta.len() || !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(digest) {
            return Ok(None);
        }
        file.rewind()?;
        if let (Some(memo), Some(stamp)) = (memo, stamp) {
            if let Ok(mut m) = memo.lock() {
                if m.len() >= 256 && !m.contains_key(dest) {
                    if let Some(key) = m.keys().next().cloned() {
                        m.remove(&key);
                    }
                }
                m.insert(dest.to_path_buf(), (stamp, digest.to_owned()));
            }
        }
    }
    Ok(Some(file))
}

struct ReconcileFolders {
    listing_complete: bool,
    legacy_dirs: Vec<String>,
    library_dirs: HashSet<String>,
    ambiguous_paths: HashSet<String>,
}

impl ReconcileFolders {
    fn discover(user_root: &Path, items: &[UserSoundDownloadItem]) -> Self {
        let mut library_dirs = HashSet::new();
        let mut seen = HashSet::new();
        let mut ambiguous_paths = HashSet::new();
        for item in items {
            if let Some((folder, inside)) = item.relative_path.split_once('/') {
                library_dirs.insert(folder.to_lowercase());
                let key = inside.to_lowercase();
                if !seen.insert(key.clone()) {
                    ambiguous_paths.insert(key);
                }
            }
        }
        let mut legacy_dirs = Vec::new();
        let mut listing_complete = false;
        if let Ok(entries) = fs::read_dir(user_root) {
            listing_complete = true;
            for entry in entries {
                let Ok(entry) = entry else {
                    listing_complete = false;
                    continue;
                };
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                if !name.starts_with('.')
                    && !library_dirs.contains(&name.to_lowercase())
                    && name == sanitize_path_segment(&name, "folder")
                    && !is_symlink_or_reparse(&entry.path())
                    && entry.path().is_dir()
                {
                    legacy_dirs.push(name);
                }
            }
        }
        legacy_dirs.sort_by_cached_key(|name| (name.to_lowercase(), name.clone()));
        Self {
            listing_complete,
            legacy_dirs,
            library_dirs,
            ambiguous_paths,
        }
    }

    fn match_file(&self, user_root: &Path, item: &UserSoundDownloadItem) -> Option<(String, u64)> {
        let relative = item.relative_path.as_str();
        if relative.contains(':') || relative.chars().any(char::is_control) {
            return None;
        }
        // Invalid components in the requested path must never be stripped by a fallback.
        let exact = validate_and_resolve_dest(user_root, relative).ok()?;
        if exact.is_file() {
            return verified_file_size(&exact, item.size, item.sha256.as_deref())
                .map(|size| (relative.to_owned(), size));
        }
        let (_, inside) = relative.split_once('/')?;
        if self.ambiguous_paths.contains(&inside.to_lowercase()) {
            return None;
        }
        let candidate = |rel: String| {
            let dest = validate_and_resolve_dest(user_root, &rel).ok()?;
            verified_file_size(&dest, item.size, item.sha256.as_deref()).map(|size| (rel, size))
        };
        // A path inside another current library is never a loose user file.
        if !inside
            .split_once('/')
            .is_some_and(|(dir, _)| self.library_dirs.contains(&dir.to_lowercase()))
        {
            if let Some(found) = candidate(inside.to_owned()) {
                return Some(found);
            }
        }
        self.legacy_dirs
            .iter()
            .find_map(|dir| candidate(format!("{dir}/{inside}")))
    }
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
        Err(format!("保存本地音效索引失败：{err}"))
    }
    #[cfg(not(windows))]
    {
        fs::rename(src, dst).map_err(|e| {
            let _ = fs::remove_file(src);
            format!("保存本地音效索引失败：{e}")
        })
    }
}

pub struct LocalSoundCache {
    index_path: PathBuf,
    hitsound_root: PathBuf,
    inner: RwLock<LocalSoundCacheFile>,
    save_lock: Mutex<()>,
    verified: VerifiedDigests,
}

impl LocalSoundCache {
    pub fn load(index_path: PathBuf, hitsound_root: PathBuf) -> Self {
        let parsed = fs::read(&index_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<LocalSoundCacheFile>(&bytes).ok())
            .filter(|f| f.version == CACHE_VERSION)
            .unwrap_or_default();
        Self {
            index_path,
            hitsound_root,
            inner: RwLock::new(parsed),
            save_lock: Mutex::new(()),
            verified: Mutex::new(HashMap::new()),
        }
    }

    pub fn hitsound_root(&self) -> &Path {
        &self.hitsound_root
    }

    fn save_atomic(&self) -> Result<(), String> {
        let _guard = self
            .save_lock
            .lock()
            .map_err(|_| "本地音效索引保存锁异常".to_string())?;
        let bytes = {
            let data = self
                .inner
                .read()
                .map_err(|_| "本地音效索引读取锁异常".to_string())?;
            serde_json::to_vec(&*data).map_err(|e| format!("序列化本地音效索引失败：{e}"))?
        };
        let parent = self
            .index_path
            .parent()
            .ok_or_else(|| "无效的索引目录".to_string())?;
        fs::create_dir_all(parent).map_err(|e| format!("创建索引目录失败：{e}"))?;
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp = parent.join(format!(
            ".local_sound_cache.tmp.{}.{seq}",
            std::process::id()
        ));
        {
            let mut f = fs::File::create(&tmp).map_err(|e| format!("创建临时索引文件失败：{e}"))?;
            if let Err(e) = f.write_all(&bytes).and_then(|_| f.flush()) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("写入临时索引文件失败：{e}"));
            }
        }
        atomic_replace_file(&tmp, &self.index_path)
    }

    fn check_indexed_file(
        &self,
        rel: &str,
        size: u64,
        digest: Option<&str>,
    ) -> std::io::Result<Option<(PathBuf, fs::File)>> {
        // A missing/disconnected cache root or user folder is not evidence that its files were deleted.
        let parts: Vec<_> = rel.split('/').collect();
        if parts.len() < 2
            || parts
                .iter()
                .any(|p| p.is_empty() || *p == "." || *p == ".." || p.contains(['\\', ':', '\0']))
        {
            return Ok(None);
        }
        let mut path = self.hitsound_root.clone();
        let root = fs::symlink_metadata(&path)?;
        if !root.is_dir() || link_metadata(&root) {
            return Ok(None);
        }
        path.push(parts[0]);
        let user = fs::symlink_metadata(&path)?;
        if !user.is_dir() || link_metadata(&user) {
            return Ok(None);
        }
        let base = path.canonicalize()?;
        let verify = || -> std::io::Result<Option<(PathBuf, fs::File)>> {
            let mut candidate = base.clone();
            for part in &parts[1..] {
                candidate.push(part);
                if link_metadata(&fs::symlink_metadata(&candidate)?) {
                    return Ok(None);
                }
            }
            let canon = candidate.canonicalize()?;
            if !canon.starts_with(&base) {
                return Ok(None);
            }
            Ok(open_verified(&canon, size, digest, Some(&self.verified))?.map(|f| (canon, f)))
        };
        match verify() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Recheck the mount in case it disappeared during the walk.
                fs::read_dir(base)?;
                Ok(None)
            }
            other => other,
        }
    }

    pub fn resolve_open_file(
        &self,
        raw_request_path: &str,
        current_user_id: Option<i64>,
    ) -> Option<(PathBuf, fs::File)> {
        let key = normalize_sound_url_key(raw_request_path)?;
        let (rel_path, expected, digest) = {
            let guard = self.inner.read().ok()?;
            let entry = guard.urls.get(&key)?;
            if key.starts_with("/community/") {
                let id = parse_community_library_id(&key)?;
                let fallback = guard
                    .catalogs
                    .values()
                    .flat_map(|c| &c.libraries)
                    .find(|lib| lib.get("id").and_then(|v| v.as_i64()) == Some(id))
                    .map(library_access)
                    .unwrap_or((None, None));
                if !cached_access_allowed(entry, fallback, current_user_id) {
                    return None;
                }
            }
            (entry.rel_path.clone(), entry.size, entry.sha256.clone())
        };
        match self.check_indexed_file(&rel_path, expected, digest.as_deref()) {
            Ok(Some(path)) => return Some(path),
            Err(_) => return None,
            Ok(None) => {}
        }
        let mut removed = false;
        if let Ok(mut guard) = self.inner.write() {
            if guard.urls.get(&key).is_some_and(|entry| {
                entry.rel_path == rel_path && entry.size == expected && entry.sha256 == digest
            }) {
                guard.urls.remove(&key);
                removed = true;
            }
        }
        if removed {
            let _ = self.save_atomic();
        }
        None
    }

    #[cfg(test)]
    fn resolve_disk_file(&self, path: &str, uid: Option<i64>) -> Option<PathBuf> {
        self.resolve_open_file(path, uid).map(|(p, _)| p)
    }

    pub fn register_downloaded_items(
        &self,
        safe_user: &str,
        entries: &[(
            String,
            String,
            u64,
            Option<String>,
            Option<i64>,
            Option<String>,
        )],
    ) -> Result<usize, String> {
        if entries.is_empty() {
            return Ok(0);
        }
        let mut added = 0usize;
        {
            let mut guard = self
                .inner
                .write()
                .map_err(|_| "本地音效索引写入锁异常".to_string())?;
            let mut restricted_ids = HashSet::new();
            for (raw_url, rel_inside_user, size, visibility, owner_id, sha256) in entries {
                let Some(url_key) = normalize_sound_url_key(raw_url) else {
                    continue;
                };
                let Ok(rel_path) = sanitize_relative_path_under_user(safe_user, rel_inside_user)
                else {
                    continue;
                };
                if visibility.as_deref() == Some("private") {
                    if let Some(id) = parse_community_library_id(&url_key) {
                        restricted_ids.insert(id);
                    }
                }
                guard.urls.insert(
                    url_key,
                    LocalSoundUrlEntry {
                        rel_path,
                        size: *size,
                        sha256: sha256.clone(),
                        visibility: visibility.clone(),
                        owner_id: *owner_id,
                    },
                );
                added += 1;
            }
            // A download can finish while its owner is signing out. Revoke
            // the old catalog immediately even if reconciliation never runs.
            if !restricted_ids.is_empty() {
                for lib in guard.catalogs.values_mut().flat_map(|c| &mut c.libraries) {
                    if lib["id"]
                        .as_i64()
                        .is_some_and(|id| restricted_ids.contains(&id))
                    {
                        lib["visibility"] = "private".into();
                    }
                }
            }
        }
        if added > 0 {
            self.save_atomic()?;
        }
        Ok(added)
    }

    pub fn list_existing_user_folders(&self) -> Vec<String> {
        if is_symlink_or_reparse(&self.hitsound_root) {
            return Vec::new();
        }
        let Ok(rd) = fs::read_dir(&self.hitsound_root) else {
            return Vec::new();
        };
        let mut folders = Vec::new();
        for entry in rd.flatten() {
            let path = entry.path();
            if is_symlink_or_reparse(&path) {
                continue;
            }
            if path.is_dir() {
                if let Some(name) = entry.file_name().to_str() {
                    if !name.starts_with('.') {
                        folders.push(name.to_string());
                    }
                }
            }
        }
        folders.sort_by_key(|a| a.to_lowercase());
        folders
    }

    pub fn reconcile_user_sounds(
        &self,
        req: ReconcileLocalUserSoundsRequest,
    ) -> Result<ReconcileLocalUserSoundsResult, String> {
        let safe_user = sanitize_path_segment(&req.username, "user");
        let user_root = self.hitsound_root.join(&safe_user);
        let total_items = req.items.len();

        let access: HashMap<i64, (Option<String>, Option<i64>)> = req
            .libraries
            .iter()
            .filter_map(|lib| {
                let id = lib.get("id")?.as_i64()?;
                let (visibility, owner_id) = library_access(lib);
                Some((id, (visibility.map(str::to_owned), owner_id)))
            })
            .collect();
        let mut matched: Vec<(String, LocalSoundUrlEntry)> = Vec::new();
        let mut listing_complete = false;
        if !is_symlink_or_reparse(&self.hitsound_root)
            && !is_symlink_or_reparse(&user_root)
            && user_root.is_dir()
        {
            let folders = ReconcileFolders::discover(&user_root, &req.items);
            listing_complete = folders.listing_complete;
            for item in &req.items {
                if validate_local_sound_url(&item.url).is_err() {
                    continue;
                }
                let Some(url_key) = normalize_sound_url_key(&item.url) else {
                    continue;
                };
                let Some((matched_rel_inside_user, size)) = folders.match_file(&user_root, item)
                else {
                    continue;
                };
                let Ok(rel_path) =
                    sanitize_relative_path_under_user(&safe_user, &matched_rel_inside_user)
                else {
                    continue;
                };
                let (visibility, owner_id) = parse_community_library_id(&url_key)
                    .and_then(|id| access.get(&id).cloned())
                    .unwrap_or_default();
                matched.push((
                    url_key,
                    LocalSoundUrlEntry {
                        rel_path,
                        size,
                        sha256: item.sha256.clone(),
                        visibility,
                        owner_id,
                    },
                ));
            }
        }

        let (matched_files, catalog) = {
            let mut guard = self
                .inner
                .write()
                .map_err(|_| "本地音效索引写入锁异常".to_string())?;
            let folder_key = safe_user.to_lowercase();
            // A guest's plan omits the owner's private libraries. Keep their known
            // paths reserved across scans, even when no public file matches.
            let mut private_catalog = guard.catalogs.remove(&req.user_key);
            let mut private_ids = HashSet::new();
            if let Some(old) = &mut private_catalog {
                old.libraries.retain(|lib| {
                    lib["id"].as_i64().is_some_and(|id| {
                        !access.contains_key(&id)
                            && library_access(lib).0 != Some("public")
                            && private_ids.insert(id)
                    })
                });
                old.files_by_library
                    .retain(|key, _| key.parse::<i64>().is_ok_and(|id| private_ids.contains(&id)));
            }
            // Only keep a previous public mapping if it is still in the latest plan
            // and its verification was interrupted. Refresh permissions even when offline.
            let matched_urls: HashSet<_> = matched.iter().map(|(url, _)| url.clone()).collect();
            for item in &req.items {
                if validate_local_sound_url(&item.url).is_err() {
                    continue;
                }
                let Some(key) = normalize_sound_url_key(&item.url) else {
                    continue;
                };
                if matched_urls.contains(&key) {
                    continue;
                }
                let Some(old) = guard.urls.get(&key) else {
                    continue;
                };
                let Some((folder, _)) = old.rel_path.split_once('/') else {
                    continue;
                };
                if folder != safe_user && !(cfg!(windows) && folder.to_lowercase() == folder_key) {
                    continue;
                }
                if item.size != 0 && old.size != 0 && item.size != old.size {
                    continue;
                }
                if item
                    .sha256
                    .as_ref()
                    .zip(old.sha256.as_ref())
                    .is_some_and(|(a, b)| !a.eq_ignore_ascii_case(b))
                {
                    continue;
                }
                let size = if item.size == 0 { old.size } else { item.size };
                let digest = item.sha256.clone().or_else(|| old.sha256.clone());
                let preserve = match self.check_indexed_file(&old.rel_path, size, digest.as_deref())
                {
                    // An incomplete directory listing can miss a known readable legacy directory.
                    Ok(Some(_)) => !listing_complete,
                    Ok(None) => false,
                    Err(_) => true,
                };
                if preserve {
                    let (visibility, owner_id) = parse_community_library_id(&key)
                        .and_then(|id| access.get(&id).cloned())
                        .unwrap_or_default();
                    matched.push((
                        key,
                        LocalSoundUrlEntry {
                            rel_path: old.rel_path.clone(),
                            size,
                            sha256: digest,
                            visibility,
                            owner_id,
                        },
                    ));
                }
            }
            let mut private_paths = HashSet::new();
            let mut private_count = 0;
            guard.urls.retain(|url, entry| {
                let Some((folder, _)) = entry.rel_path.split_once('/') else {
                    return true;
                };
                if folder != safe_user && !(cfg!(windows) && folder.to_lowercase() == folder_key) {
                    return true;
                }
                let retain = parse_community_library_id(url).is_some_and(|id| {
                    !access.contains_key(&id)
                        && (private_ids.contains(&id)
                            || entry.visibility.as_deref() == Some("private"))
                });
                if retain {
                    private_paths.insert(entry.rel_path.to_lowercase());
                    private_count += 1;
                }
                retain
            });
            matched.retain(|(_, entry)| !private_paths.contains(&entry.rel_path.to_lowercase()));
            let matched_files = matched.len();
            guard.urls.extend(matched);
            let catalog = (matched_files > 0).then(|| CachedUserCatalog {
                user_key: req.user_key.clone(),
                username: req.username,
                folder_name: safe_user.clone(),
                updated_at: now_ms(),
                matched_files,
                libraries: req.libraries,
                files_by_library: req.files_by_library,
            });
            let mut stored = catalog.clone();
            if let Some(mut old) =
                private_catalog.filter(|old| !old.libraries.is_empty() && private_count > 0)
            {
                if let Some(current) = &mut stored {
                    current.libraries.extend(old.libraries);
                    current.files_by_library.extend(old.files_by_library);
                    current.matched_files += private_count;
                } else {
                    old.matched_files = private_count;
                    stored = Some(old);
                }
            }
            if let Some(stored) = stored {
                guard.catalogs.insert(req.user_key.clone(), stored);
            }
            (matched_files, catalog)
        };

        self.save_atomic()?;

        Ok(ReconcileLocalUserSoundsResult {
            user_key: req.user_key,
            folder_name: safe_user,
            matched_files,
            total_items,
            catalog,
        })
    }

    pub fn snapshot_state(&self, current_user_id: Option<i64>) -> LocalSoundCacheStateResponse {
        let existing_folders = self.list_existing_user_folders();
        let existing_set: HashSet<String> =
            existing_folders.iter().map(|s| s.to_lowercase()).collect();
        let guard = self.inner.read().ok();
        let (cached_users, total_indexed_urls) = match guard {
            Some(g) => {
                // Count each indexed URL once. Catalog metadata can include uncached or private files.
                let mut counts = HashMap::<String, HashMap<Option<i64>, usize>>::new();
                let mut visible_total = 0;
                let access: HashMap<_, _> = g
                    .catalogs
                    .values()
                    .flat_map(|c| &c.libraries)
                    .filter_map(|lib| Some((lib["id"].as_i64()?, library_access(lib))))
                    .collect();
                for (url, entry) in &g.urls {
                    let library = parse_community_library_id(url);
                    if url.starts_with("/community/") {
                        let Some(id) = library else { continue };
                        let (visibility, owner) = access.get(&id).copied().unwrap_or_default();
                        if !cached_access_allowed(entry, (visibility, owner), current_user_id) {
                            continue;
                        }
                    }
                    visible_total += 1;
                    if let Some((folder, _)) = entry.rel_path.split_once('/') {
                        *counts
                            .entry(folder.to_lowercase())
                            .or_default()
                            .entry(library)
                            .or_default() += 1;
                    }
                }
                let catalogs = g
                    .catalogs
                    .iter()
                    .filter_map(|(key, catalog)| {
                        if !existing_set.contains(&catalog.folder_name.to_lowercase()) {
                            return None;
                        }
                        let mut catalog = catalog.clone();
                        catalog.libraries.retain(|lib| {
                            let (v, o) = library_access(lib);
                            is_library_allowed_for_user(v, o, current_user_id)
                        });
                        let allowed: HashSet<String> = catalog
                            .libraries
                            .iter()
                            .filter_map(|lib| {
                                lib.get("id")
                                    .and_then(|id| id.as_i64())
                                    .map(|id| id.to_string())
                            })
                            .collect();
                        catalog
                            .files_by_library
                            .retain(|id, _| allowed.contains(id));
                        catalog.matched_files = counts
                            .get(&catalog.folder_name.to_lowercase())
                            .into_iter()
                            .flatten()
                            .filter(|(id, _)| id.is_none_or(|id| allowed.contains(&id.to_string())))
                            .map(|(_, count)| count)
                            .sum();
                        if catalog.libraries.is_empty() {
                            None
                        } else {
                            Some((key.clone(), catalog))
                        }
                    })
                    .collect();
                (catalogs, visible_total)
            }
            None => (HashMap::new(), 0),
        };
        LocalSoundCacheStateResponse {
            existing_folders,
            cached_users,
            total_indexed_urls,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(paths: &[(&str, &str)]) -> ReconcileLocalUserSoundsRequest {
        ReconcileLocalUserSoundsRequest {
            user_key: "user:42".into(),
            username: "Alice".into(),
            libraries: vec![
                serde_json::json!({"id":7,"visibility":"public","owner_id":42,"status":"visible","verification_status":"approved"}),
                serde_json::json!({"id":8,"visibility":"private","owner_id":42}),
            ],
            files_by_library: HashMap::new(),
            items: paths
                .iter()
                .map(|(url, rel)| UserSoundDownloadItem {
                    url: (*url).into(),
                    relative_path: (*rel).into(),
                    size: 0,
                    sha256: None,
                    visibility: None,
                    owner_id: None,
                })
                .collect(),
        }
    }

    #[test]
    fn manifest_size_and_digest_guard_reconcile_and_later_playback() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("Hitsound");
        let pack = root.join("Alice/Pack");
        fs::create_dir_all(&pack).unwrap();
        let file = pack.join("x.wav");
        fs::write(&file, b"good").unwrap();
        let cache = LocalSoundCache::load(t.path().join("cache.json"), root);
        let mut req = request(&[("/community/7/x.wav", "Pack/x.wav")]);
        use sha2::{Digest, Sha256};
        req.items[0].sha256 = Some(format!("{:x}", Sha256::digest(b"good")));
        req.items[0].size = 5;
        assert_eq!(
            cache
                .reconcile_user_sounds(req.clone())
                .unwrap()
                .matched_files,
            0
        );
        req.items[0].size = 4;
        assert_eq!(
            cache
                .reconcile_user_sounds(req.clone())
                .unwrap()
                .matched_files,
            1
        );
        fs::write(&file, b"stale").unwrap();
        assert!(cache
            .resolve_disk_file("/community/7/x.wav", None)
            .is_none());
        fs::write(&file, b"else").unwrap();
        assert_eq!(cache.reconcile_user_sounds(req).unwrap().matched_files, 0);
    }

    #[cfg(windows)]
    #[test]
    fn a_same_length_replacement_is_reverified_before_playback() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("audio.wav");
        fs::write(&path, b"good").unwrap();
        let memo = Mutex::new(HashMap::new());
        use sha2::{Digest, Sha256};
        let sha = format!("{:x}", Sha256::digest(b"good"));
        for _ in 0..2 {
            assert!(open_verified(&path, 4, Some(&sha), Some(&memo))
                .unwrap()
                .is_some());
        }
        let altered = temp.path().join("replacement.wav");
        fs::write(&altered, b"else").unwrap();
        atomic_replace_file(&altered, &path).unwrap();
        assert!(open_verified(&path, 4, Some(&sha), Some(&memo))
            .unwrap()
            .is_none());
    }

    #[cfg(windows)]
    #[test]
    fn repeated_reads_reuse_the_verified_stamp_and_detect_an_in_place_edit() {
        use sha2::{Digest, Sha256};
        use std::io::Write;
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("large.wav");
        let data = vec![7u8; 16 * 1024 * 1024];
        fs::write(&path, &data).unwrap();
        let sha = format!("{:x}", Sha256::digest(&data));
        let memo = Mutex::new(HashMap::new());
        let open = || open_verified(&path, data.len() as u64, Some(&sha), Some(&memo)).unwrap();
        let cold = std::time::Instant::now();
        let modified = open().unwrap().metadata().unwrap().modified().unwrap();
        let cold = cold.elapsed();
        let warm = std::time::Instant::now();
        for _ in 0..32 {
            assert!(open().is_some());
        }
        eprintln!(
            "16 MiB cold {:?}, 32 subsequent opens {:?}",
            cold,
            warm.elapsed()
        );
        // Filesystems without a reliable stamp use the safe full-hash fallback.
        let mut file = fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.write_all(&[8]).unwrap();
        file.set_modified(modified).unwrap();
        drop(file);
        assert!(open().is_none());
    }

    #[cfg(windows)]
    #[test]
    fn temporarily_locked_audio_preserves_its_mapping_across_rescan_and_restart() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path().join("Alice");
        fs::create_dir(&user).unwrap();
        let file = user.join("s.wav");
        fs::write(&file, b"audio").unwrap();
        let plan = request(&[("/community/7/s.wav", "s.wav")]);
        let index = tmp.path().join("index.json");
        let cache = LocalSoundCache::load(index.clone(), tmp.path().into());
        assert_eq!(
            cache
                .reconcile_user_sounds(plan.clone())
                .unwrap()
                .matched_files,
            1
        );
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&file)
            .unwrap();
        assert!(cache
            .resolve_disk_file("/community/7/s.wav", None)
            .is_none());
        assert_eq!(cache.reconcile_user_sounds(plan).unwrap().matched_files, 1);
        drop(lock);
        assert!(LocalSoundCache::load(index, tmp.path().into())
            .resolve_disk_file("/community/7/s.wav", None)
            .is_some());
    }

    #[test]
    fn disconnected_user_folder_survives_play_scan_and_restart_with_latest_permissions() {
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path().join("Alice");
        fs::create_dir(&user).unwrap();
        fs::write(user.join("a.wav"), b"audio").unwrap();
        fs::write(user.join("b.wav"), b"audio").unwrap();
        let index = tmp.path().join("index.json");
        let cache = LocalSoundCache::load(index.clone(), tmp.path().into());
        let url = "/community/7/a.wav";
        cache
            .reconcile_user_sounds(request(&[(url, "a.wav"), ("/community/7/b.wav", "b.wav")]))
            .unwrap();
        fs::rename(&user, tmp.path().join("detached")).unwrap();
        assert!(cache.resolve_disk_file(url, None).is_none());
        let mut plan = request(&[(url, "a.wav")]);
        plan.libraries[0]["visibility"] = "private".into();
        cache.reconcile_user_sounds(plan).unwrap();
        fs::rename(tmp.path().join("detached"), &user).unwrap();
        let cache = LocalSoundCache::load(index, tmp.path().into());
        assert!(cache.resolve_disk_file(url, None).is_none());
        assert!(cache.resolve_disk_file(url, Some(42)).is_some());
        assert!(cache
            .resolve_disk_file("/community/7/b.wav", Some(42))
            .is_none());
    }

    #[test]
    fn resolves_actual_paths_in_exact_flat_then_sorted_legacy_order() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Hitsound");
        let user = root.join("Alice");
        for dir in ["Z old", ".hidden", "A old", "Current", ""] {
            fs::create_dir_all(user.join(dir).join("drums")).unwrap();
            for name in ["exact", "flat", "legacy"] {
                fs::write(user.join(dir).join(format!("drums/{name}.wav")), b"audio").unwrap();
            }
        }
        fs::remove_file(user.join("Current/drums/flat.wav")).unwrap();
        fs::remove_file(user.join("Current/drums/legacy.wav")).unwrap();
        fs::remove_file(user.join("drums/legacy.wav")).unwrap();
        let index = tmp.path().join("cache.json");
        let cache = LocalSoundCache::load(index.clone(), root.clone());
        let res = cache
            .reconcile_user_sounds(request(&[
                ("/community/7/e.wav", "Current/drums/exact.wav"),
                ("/community/7/f.wav", "Current/drums/flat.wav"),
                ("/community/8/l.wav", "Current/drums/legacy.wav"),
            ]))
            .unwrap();
        assert_eq!(res.matched_files, 3);
        let reloaded = LocalSoundCache::load(index, root);
        for (url, path) in [
            ("/community/7/e.wav", "Current/drums/exact.wav"),
            ("/community/7/f.wav", "drums/flat.wav"),
            ("/community/8/l.wav", "A old/drums/legacy.wav"),
        ] {
            assert_eq!(
                reloaded.resolve_disk_file(url, Some(42)),
                Some(fs::canonicalize(user.join(path)).unwrap())
            );
        }
        assert!(reloaded
            .resolve_disk_file("/community/8/l.wav", None)
            .is_none());
        assert_eq!(
            reloaded.snapshot_state(None).cached_users["user:42"].matched_files,
            2
        );
    }

    #[test]
    fn guest_badge_counts_only_accessible_indexed_urls() {
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path().join("Alice");
        fs::create_dir_all(&user).unwrap();
        fs::write(user.join("one.wav"), b"one").unwrap();
        fs::write(user.join("two.wav"), b"two").unwrap();
        let cache = LocalSoundCache::load(tmp.path().join("index.json"), tmp.path().into());
        cache
            .reconcile_user_sounds(request(&[
                ("/community/7/a.wav", "one.wav"),
                ("/community/8/b.wav", "two.wav"),
            ]))
            .unwrap();
        assert_eq!(
            cache.snapshot_state(None).cached_users["user:42"].matched_files,
            1
        );
        assert_eq!(
            cache.snapshot_state(Some(42)).cached_users["user:42"].matched_files,
            2
        );
        assert_eq!(cache.snapshot_state(None).total_indexed_urls, 1);
    }

    #[test]
    fn public_only_rescans_keep_previously_indexed_private_files_separate() {
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path().join("Alice");
        fs::create_dir_all(user.join("Old")).unwrap();
        fs::write(user.join("Old/hit.wav"), b"sample").unwrap();
        let index = tmp.path().join("index.json");
        let cache = LocalSoundCache::load(index.clone(), tmp.path().into());
        cache
            .reconcile_user_sounds(request(&[("/community/8/hit.wav", "Old/hit.wav")]))
            .unwrap();
        for pass in 0..2 {
            let mut public = request(&[("/community/7/hit.wav", "Current/hit.wav")]);
            if cfg!(windows) && pass == 1 {
                public.username = "ALICE".into();
            }
            public.libraries.truncate(1);
            let result = cache.reconcile_user_sounds(public).unwrap();
            assert_eq!(result.matched_files, 0);
            assert!(result.catalog.is_none());
        }
        let cache = LocalSoundCache::load(index, tmp.path().into());
        assert!(cache
            .resolve_disk_file("/community/8/hit.wav", Some(42))
            .is_some());
        assert!(cache
            .resolve_disk_file("/community/7/hit.wav", None)
            .is_none());
        assert_eq!(
            cache.snapshot_state(Some(42)).cached_users["user:42"].matched_files,
            1
        );
        assert!(cache.snapshot_state(None).cached_users.is_empty());
    }

    #[test]
    fn ambiguous_names_require_exact_library_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path().join("Alice");
        fs::create_dir_all(user.join("Private")).unwrap();
        fs::write(user.join("Private/hit.wav"), b"private").unwrap();
        fs::write(user.join("shared.wav"), b"ambiguous").unwrap();
        fs::write(user.join("unique.wav"), b"unique").unwrap();
        let cache = LocalSoundCache::load(tmp.path().join("index.json"), tmp.path().into());
        let result = cache
            .reconcile_user_sounds(request(&[
                ("/community/7/hit.wav", "Public/hit.wav"),
                ("/community/8/hit.wav", "Private/hit.wav"),
                ("/community/7/shared.wav", "Public/shared.wav"),
                ("/community/8/shared.wav", "Private/shared.wav"),
                ("/community/7/unique.wav", "Public/unique.wav"),
            ]))
            .unwrap();
        assert_eq!(result.matched_files, 2);
        for url in [
            "/community/7/hit.wav",
            "/community/7/shared.wav",
            "/community/8/shared.wav",
        ] {
            assert!(cache.resolve_disk_file(url, Some(42)).is_none());
        }
    }

    #[test]
    fn refuses_empty_files_and_invalid_input_before_fallback() {
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path().join("Alice");
        fs::create_dir_all(user.join("Pack")).unwrap();
        fs::write(user.join("Pack/empty.wav"), b"").unwrap();
        fs::write(user.join("Pack/a_b.wav"), b"audio").unwrap();
        fs::write(user.join("hit.wav"), b"audio").unwrap();
        let cache = LocalSoundCache::load(tmp.path().join("index.json"), tmp.path().into());
        let result = cache
            .reconcile_user_sounds(request(&[
                ("/sounds/empty.wav", "Pack/empty.wav"),
                ("/sounds/bad.wav", "Pack/a\tb.wav"),
                ("/sounds/drive.wav", "Pack/C:/hit.wav"),
                ("/sounds/up.wav", "../hit.wav"),
                ("/sounds/text.wav", "Pack/file.txt"),
            ]))
            .unwrap();
        assert_eq!(result.matched_files, 0);
    }

    #[cfg(windows)]
    #[test]
    fn refuses_reparse_points_at_cache_root_and_legacy_directories() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Hitsound");
        let user = root.join("Alice");
        let actual = tmp.path().join("actual");
        fs::create_dir_all(&user).unwrap();
        fs::create_dir_all(&actual).unwrap();
        fs::write(actual.join("hit.wav"), b"audio").unwrap();
        let junction = |link: &Path, target: &Path| {
            assert!(std::process::Command::new("cmd")
                .current_dir(tmp.path())
                .args(["/d", "/c", "mklink", "/j"])
                .arg(link)
                .arg(target)
                .output()
                .unwrap()
                .status
                .success());
        };
        junction(&user.join("old"), &actual);
        junction(&tmp.path().join("linked"), &root);
        fs::write(user.join("exact.wav"), b"audio").unwrap();
        let cache = LocalSoundCache::load(tmp.path().join("index.json"), root);
        assert_eq!(
            cache
                .reconcile_user_sounds(request(&[("/sounds/h.wav", "New/hit.wav")]))
                .unwrap()
                .matched_files,
            0
        );
        let linked =
            LocalSoundCache::load(tmp.path().join("index.json"), tmp.path().join("linked"));
        assert_eq!(
            linked
                .reconcile_user_sounds(request(&[("/sounds/e.wav", "exact.wav")]))
                .unwrap()
                .matched_files,
            0
        );
        assert!(linked.list_existing_user_folders().is_empty());
    }

    #[test]
    fn access_and_catalog_filtering_follow_current_user() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sounds");
        fs::create_dir_all(root.join("Alice")).unwrap();
        fs::write(root.join("Alice/a.wav"), b"a").unwrap();
        let cache = LocalSoundCache::load(tmp.path().join("index.json"), root.clone());
        cache
            .register_downloaded_items(
                "Alice",
                &[
                    (
                        "/community/7/a.wav".into(),
                        "a.wav".into(),
                        1,
                        None,
                        None,
                        None,
                    ),
                    ("/sounds/a.wav".into(), "a.wav".into(), 1, None, None, None),
                ],
            )
            .unwrap();
        let catalog = CachedUserCatalog {
            user_key: "a".into(),
            username: "Alice".into(),
            folder_name: "alice".into(),
            updated_at: 0,
            matched_files: 1,
            libraries: vec![
                serde_json::json!({"id":7,"visibility":"private","owner_id":42}),
                serde_json::json!({"id":8,"visibility":"public","status":"visible","verification_status":"verified"}),
            ],
            files_by_library: HashMap::from([("7".into(), vec![]), ("8".into(), vec![])]),
        };
        cache
            .inner
            .write()
            .unwrap()
            .catalogs
            .insert("a".into(), catalog);
        assert!(cache
            .resolve_disk_file("/community/7/a.wav", None)
            .is_none());
        assert!(cache
            .resolve_disk_file("/community/7/a.wav", Some(42))
            .is_some());
        assert!(cache.resolve_disk_file("/sounds/a.wav", None).is_some());
        let anonymous = cache.snapshot_state(None);
        assert_eq!(anonymous.cached_users["a"].libraries.len(), 1);
        assert!(!anonymous.cached_users["a"]
            .files_by_library
            .contains_key("7"));
        assert_eq!(
            cache.snapshot_state(Some(42)).cached_users["a"]
                .libraries
                .len(),
            2
        );
        fs::remove_dir_all(root.join("Alice")).unwrap();
        assert!(cache.snapshot_state(Some(42)).cached_users.is_empty());
        assert_eq!(parse_community_library_id("/community/7/a"), Some(7));
        assert_eq!(parse_community_library_id("/community/no/a"), None);
        assert!(!is_library_allowed_for_user(None, None, None));
    }

    #[test]
    fn private_download_revokes_the_previous_public_catalog_before_reconcile() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sounds");
        fs::create_dir_all(root.join("Alice")).unwrap();
        for name in ["a.wav", "b.wav"] {
            fs::write(root.join("Alice").join(name), b"a").unwrap();
        }
        let index = tmp.path().join("cache.json");
        let cache = LocalSoundCache::load(index.clone(), root.clone());
        let mut plan = request(&[
            ("/community/7/a.wav", "a.wav"),
            ("/community/7/b.wav", "b.wav"),
        ]);
        plan.libraries.truncate(1);
        cache.reconcile_user_sounds(plan).unwrap();
        assert_eq!(cache.snapshot_state(None).total_indexed_urls, 2);
        cache
            .register_downloaded_items(
                "Alice",
                &[(
                    "/community/7/a.wav".into(),
                    "a.wav".into(),
                    1,
                    Some("private".into()),
                    Some(42),
                    None,
                )],
            )
            .unwrap();
        let fresh = LocalSoundCache::load(index, root);
        assert!(fresh.snapshot_state(None).cached_users.is_empty());
        assert!(fresh
            .resolve_disk_file("/community/7/b.wav", None)
            .is_none());
        assert_eq!(fresh.snapshot_state(Some(42)).total_indexed_urls, 2);
    }

    #[test]
    fn restricted_catalogs_are_owner_only_on_disk_and_after_logout() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sounds");
        fs::create_dir_all(root.join("Alice")).unwrap();
        fs::write(root.join("Alice/a.wav"), b"a").unwrap();
        let index = tmp.path().join("cache.json");
        let url = "/community/7/a.wav";
        let cache = LocalSoundCache::load(index.clone(), root.clone());
        cache
            .register_downloaded_items(
                "Alice",
                &[(
                    url.into(),
                    "a.wav".into(),
                    1,
                    Some("public".into()),
                    Some(42),
                    None,
                )],
            )
            .unwrap();
        assert!(cache.resolve_disk_file(url, None).is_none());
        assert!(cache.resolve_disk_file(url, Some(42)).is_some());
        for (status, review) in [
            ("hidden", "verified"),
            ("visible", "pending"),
            ("visible", "rejected"),
            ("visible", ""),
            ("", "approved"),
        ] {
            let mut plan = request(&[(url, "a.wav")]);
            plan.libraries.truncate(1);
            plan.libraries[0]["verification_status"] = review.into();
            plan.libraries[0]["status"] = status.into();
            assert_eq!(cache.reconcile_user_sounds(plan).unwrap().matched_files, 1);
            let fresh = LocalSoundCache::load(index.clone(), root.clone());
            assert!(fresh.resolve_disk_file(url, Some(42)).is_some());
            for viewer in [None, Some(91)] {
                assert!(fresh.resolve_disk_file(url, viewer).is_none());
                assert!(fresh.snapshot_state(viewer).cached_users.is_empty());
                assert_eq!(fresh.snapshot_state(viewer).total_indexed_urls, 0);
            }
        }
    }

    #[test]
    fn normalizes_sound_urls_and_rejects_traversal() {
        assert_eq!(
            normalize_sound_url_key("/community/12/My%20Pack/%E6%B5%8B%E8%AF%95%201.wav?v=2")
                .as_deref(),
            Some("/community/12/My Pack/测试 1.wav")
        );
        assert_eq!(
            normalize_sound_url_key("/sounds/soft-hitclap.wav").as_deref(),
            Some("/sounds/soft-hitclap.wav")
        );
        assert_eq!(
            normalize_sound_url_key("/sounds-extra/drum/kick.ogg").as_deref(),
            Some("/sounds-extra/drum/kick.ogg")
        );
        assert_eq!(
            normalize_sound_url_key("/samples/official/v2/normal/hitnormal.wav"),
            None
        );
        assert_eq!(normalize_sound_url_key("/community/../secret.wav"), None);
        assert_eq!(
            normalize_sound_url_key("/community/12/%2e%2e/secret.wav"),
            None
        );
        assert_eq!(
            normalize_sound_url_key("https://evil.com/community/1/a.wav"),
            None
        );
    }

    #[test]
    fn registers_reconciles_legacy_files_persists_and_prunes_deleted_files() {
        let tmp = tempfile::tempdir().unwrap();
        let index_path = tmp.path().join("local_sound_cache.json");
        let hitsound_root = tmp.path().join("Hitsound");

        // Pre-existing legacy downloaded file on disk before index existed
        let legacy_dir = hitsound_root.join("Alice").join("Pack A");
        fs::create_dir_all(&legacy_dir).unwrap();
        let wav_path = legacy_dir.join("kick 1.wav");
        fs::write(&wav_path, b"RIFFDATA").unwrap();

        let cache = LocalSoundCache::load(index_path.clone(), hitsound_root.clone());
        assert_eq!(
            cache.list_existing_user_folders(),
            vec!["Alice".to_string()]
        );

        let rec = cache
            .reconcile_user_sounds(ReconcileLocalUserSoundsRequest {
                user_key: "user:42".to_string(),
                username: "Alice".to_string(),
                libraries: vec![serde_json::json!({ "id": 7, "library_name": "Pack A", "visibility": "public", "status": "visible", "verification_status":"approved" })],
                files_by_library: HashMap::from([(
                    "7".to_string(),
                    vec![serde_json::json!({ "name": "kick 1.wav", "path": "kick 1.wav" })],
                )]),
                items: vec![
                    UserSoundDownloadItem {
                        url: "/community/7/kick%201.wav".to_string(),
                        relative_path: "Pack A/kick 1.wav".to_string(),
                        size: 8,
                        sha256: None,
                        visibility: None,
                        owner_id: None,
                    },
                    UserSoundDownloadItem {
                        url: "/community/7/missing.wav".to_string(),
                        relative_path: "Pack A/missing.wav".to_string(),
                        size: 10,
                        sha256: None,
                        visibility: None,
                        owner_id: None,
                    },
                ],
            })
            .unwrap();

        assert_eq!(rec.matched_files, 1);
        assert_eq!(rec.total_items, 2);
        assert!(rec.catalog.is_some());

        // Reload from disk to verify atomic JSON persistence
        let reloaded = LocalSoundCache::load(index_path, hitsound_root.clone());
        let resolved = reloaded
            .resolve_disk_file("/community/7/kick%201.wav", None)
            .expect("should resolve legacy file");
        assert_eq!(fs::read(&resolved).unwrap(), b"RIFFDATA");
        assert!(reloaded
            .resolve_disk_file("/community/7/missing.wav", None)
            .is_none());

        // Delete file manually -> resolve returns None and prunes stale entry
        fs::remove_file(&wav_path).unwrap();
        assert!(reloaded
            .resolve_disk_file("/community/7/kick%201.wav", None)
            .is_none());
        assert_eq!(reloaded.snapshot_state(None).total_indexed_urls, 0);
        let again = LocalSoundCache::load(reloaded.index_path.clone(), hitsound_root);
        assert_eq!(again.snapshot_state(None).total_indexed_urls, 0);
    }
}
