use crate::local_save::ensure_no_symlink_components;
use crate::net_proxy::ProxyAwareClientPool;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use percent_encoding::{utf8_percent_encode, AsciiSet, CONTROLS};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tempfile::NamedTempFile;
use tokio::task::JoinSet;
use url::Url;

const TIMBRE_IDS: [&str; 4] = ["piano", "acoustic-guitar", "electric-guitar", "violin"];
const DOWNLOAD_CONCURRENCY: usize = 4;
const MAX_SAMPLE_BYTES: usize = 25 * 1024 * 1024;
const PATH_SEGMENT_ENCODE_SET: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'%')
    .add(b'<')
    .add(b'>')
    .add(b'?')
    .add(b'`')
    .add(b'{')
    .add(b'}');

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiTimbreStatus {
    pub id: String,
    pub built_in: bool,
    pub installed: bool,
    pub file_count: usize,
    pub total_bytes: u64,
    pub dir_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiTimbreManifestSample {
    pub file: String,
    pub root_note: u8,
    pub layer: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiTimbreManifest {
    pub version: u32,
    pub id: String,
    pub license: String,
    pub samples: Vec<MidiTimbreManifestSample>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiTimbreDownloadFile {
    pub file: String,
    pub root_note: u8,
    pub layer: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MidiTimbreProgressEvent {
    pub id: String,
    pub completed: usize,
    pub total: usize,
    pub current_file: String,
}

pub fn resolve_midi_timbres_root(data_root: &Path) -> PathBuf {
    let exe = std::env::current_exe().ok();
    choose_root(exe.as_deref().and_then(Path::parent), data_root)
}

fn choose_root(exe_dir: Option<&Path>, data_root: &Path) -> PathBuf {
    if let Some(parent) = exe_dir {
        let root = parent.join("MidiTimbres");
        let writable = || -> std::io::Result<()> {
            ensure_no_symlink_components(parent, Path::new("MidiTimbres"))
                .map_err(std::io::Error::other)?;
            fs::create_dir_all(&root)?;
            let mut probe = NamedTempFile::new_in(&root)?;
            probe.write_all(b"probe")?;
            probe.close()
        };
        if writable().is_ok() {
            return root;
        }
    }
    data_root.join("MidiTimbres")
}

fn clean_display_path(path: &Path) -> String {
    let normalized = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    normalized
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/")
}

pub fn is_safe_rel_path(rel: &str) -> bool {
    if rel.is_empty()
        || rel.len() > 256
        || rel.starts_with('/')
        || rel.contains('\\')
        || rel.contains(':')
        || rel.chars().any(|c| (c as u32) < 0x20 || (c as u32) == 0x7f)
    {
        return false;
    }
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return false;
        }
    }
    true
}

fn join_rel_path(base: &Path, rel: &str) -> Option<PathBuf> {
    if !is_safe_rel_path(rel) {
        return None;
    }
    let mut out = base.to_path_buf();
    for seg in rel.split('/') {
        out.push(seg);
    }
    ensure_no_symlink_components(base, Path::new(rel)).ok()?;
    Some(out)
}

fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "无效的目标文件路径".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建音色目录失败：{e}"))?;
    let mut tmp = NamedTempFile::new_in(parent).map_err(|e| format!("创建临时文件失败：{e}"))?;
    tmp.write_all(bytes)
        .map_err(|e| format!("写入音色文件失败：{e}"))?;
    tmp.flush().map_err(|e| format!("刷新音色文件失败：{e}"))?;
    tmp.persist(target)
        .map_err(|e| format!("保存音色文件失败：{}", e.error))?;
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn valid_sha256_hex(hex: &str) -> bool {
    hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

fn encode_rel_url_path(rel: &str) -> String {
    rel.split('/')
        .map(|seg| utf8_percent_encode(seg, PATH_SEGMENT_ENCODE_SET).to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn valid_download_pair(id: &str, pack_id: &str) -> bool {
    matches!(
        (id, pack_id),
        ("acoustic-guitar", "classical-guitar")
            | ("electric-guitar", "black-green-guitars")
            | ("violin", "vsco-violin")
    )
}

pub fn ensure_builtin_piano_installed(
    resources_root: &Path,
    midi_root: &Path,
) -> Result<PathBuf, String> {
    let src_dir = resources_root.join("midi").join("piano");
    ensure_no_symlink_components(resources_root, Path::new("midi/piano/manifest.json"))?;
    let manifest_src = src_dir.join("manifest.json");
    if !manifest_src.is_file() {
        return Err(format!(
            "内置钢琴音色清单不存在：{}",
            manifest_src.to_string_lossy()
        ));
    }
    let manifest_bytes =
        fs::read(&manifest_src).map_err(|e| format!("读取内置钢琴清单失败：{e}"))?;
    let manifest: MidiTimbreManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|e| format!("解析内置钢琴清单失败：{e}"))?;
    if manifest.id != "piano" || manifest.samples.is_empty() {
        return Err("内置钢琴清单格式无效".to_string());
    }

    let dest_dir = midi_root.join("piano");
    ensure_no_symlink_components(midi_root, Path::new("piano/manifest.json"))?;
    ensure_no_symlink_components(&dest_dir, Path::new("LICENSE.txt"))?;
    ensure_no_symlink_components(&src_dir, Path::new("LICENSE.txt"))?;
    fs::create_dir_all(&dest_dir).map_err(|e| format!("创建内置钢琴目录失败：{e}"))?;

    let lic_src = src_dir.join("LICENSE.txt");
    if lic_src.is_file() {
        let lic_bytes = fs::read(&lic_src).map_err(|e| format!("读取内置钢琴许可失败：{e}"))?;
        let lic_dest = dest_dir.join("LICENSE.txt");
        if fs::metadata(&lic_dest).ok().map(|m| m.len()) != Some(lic_bytes.len() as u64) {
            write_bytes_atomic(&lic_dest, &lic_bytes)?;
        }
    }

    for sample in &manifest.samples {
        let Some(src_file) = join_rel_path(&src_dir, &sample.file) else {
            return Err(format!("内置钢琴文件名非法：{}", sample.file));
        };
        let Some(dest_file) = join_rel_path(&dest_dir, &sample.file) else {
            return Err(format!("内置钢琴目标路径非法：{}", sample.file));
        };
        if verified_sample_size(&dest_file, sample).is_none() {
            let bytes = fs::read(&src_file)
                .map_err(|e| format!("读取内置钢琴采样 {} 失败：{e}", sample.file))?;
            if !valid_sha256_hex(&sample.sha256) || !matches_sample(&bytes, sample) {
                return Err(format!("内置钢琴采样校验失败：{}", sample.file));
            }
            write_bytes_atomic(&dest_file, &bytes)?;
        }
    }

    let manifest_dest = dest_dir.join("manifest.json");
    let manifest_current = fs::read(&manifest_dest)
        .ok()
        .is_some_and(|existing| existing == manifest_bytes);
    if !manifest_current {
        write_bytes_atomic(&manifest_dest, &manifest_bytes)?;
    }

    Ok(dest_dir)
}

fn inspect_timbre_status(midi_root: &Path, id: &str) -> MidiTimbreStatus {
    let dir = midi_root.join(id);
    let summary = ensure_no_symlink_components(midi_root, Path::new(id))
        .ok()
        .and_then(|_| verify_pack(&dir, id));
    let (file_count, total_bytes) = summary.unwrap_or_default();
    MidiTimbreStatus {
        id: id.to_string(),
        built_in: id == "piano",
        installed: summary.is_some(),
        file_count,
        total_bytes,
        dir_path: clean_display_path(&dir),
    }
}

fn matches_sample(bytes: &[u8], sample: &MidiTimbreManifestSample) -> bool {
    !bytes.is_empty()
        && (sample.bytes == 0 || sample.bytes == bytes.len() as u64)
        && (sample.sha256.is_empty()
            || (valid_sha256_hex(&sample.sha256)
                && sample.sha256.eq_ignore_ascii_case(&sha256_hex(bytes))))
}

fn verified_sample_size(path: &Path, sample: &MidiTimbreManifestSample) -> Option<u64> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_SAMPLE_BYTES as u64 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    matches_sample(&bytes, sample).then_some(bytes.len() as u64)
}

fn verify_pack(dir: &Path, id: &str) -> Option<(usize, u64)> {
    let bytes = fs::read(join_rel_path(dir, "manifest.json")?).ok()?;
    let manifest: MidiTimbreManifest = serde_json::from_slice(&bytes).ok()?;
    if manifest.id != id || !(1..=64).contains(&manifest.samples.len()) {
        return None;
    }
    let mut total = 0;
    for sample in &manifest.samples {
        total += verified_sample_size(&join_rel_path(dir, &sample.file)?, sample)?;
    }
    Some((manifest.samples.len(), total))
}

fn validate_files(files: &[MidiTimbreDownloadFile]) -> Result<(), String> {
    if !(1..=64).contains(&files.len()) {
        return Err("音色包必须包含 1–64 个采样".into());
    }
    let mut names = HashSet::new();
    for item in files {
        let name = item.file.to_lowercase();
        if !is_safe_rel_path(&item.file)
            || item.file.split('/').any(|s| s.ends_with(['.', ' ']))
            || matches!(
                name.split('/').next(),
                Some("manifest.json" | "license.txt")
            )
            || !names.insert(name)
            || !valid_sha256_hex(&item.sha256)
        {
            return Err(format!("音色采样路径重复或无效：{}", item.file));
        }
    }
    Ok(())
}

struct ActiveGuard<'a>(&'a Mutex<HashSet<String>>, String);

impl Drop for ActiveGuard<'_> {
    fn drop(&mut self) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.1);
    }
}

pub struct MidiTimbreManager {
    midi_root: PathBuf,
    resources_root: PathBuf,
    upstream_origin: Url,
    client: ProxyAwareClientPool,
    active_ids: Mutex<HashSet<String>>,
}

impl MidiTimbreManager {
    pub fn new(
        midi_root: PathBuf,
        resources_root: PathBuf,
        upstream_origin: Url,
    ) -> Result<Self, reqwest::Error> {
        let client = ProxyAwareClientPool::new(Arc::new(|builder| {
            builder
                .timeout(Duration::from_secs(45))
                .redirect(reqwest::redirect::Policy::none())
        }));
        Ok(Self {
            midi_root,
            resources_root,
            upstream_origin,
            client,
            active_ids: Mutex::new(HashSet::new()),
        })
    }

    pub fn list_statuses(&self) -> Vec<MidiTimbreStatus> {
        TIMBRE_IDS
            .iter()
            .map(|id| inspect_timbre_status(&self.midi_root, id))
            .collect()
    }

    pub fn delete_timbre(&self, id: &str) -> Result<MidiTimbreStatus, String> {
        if id == "piano" {
            return Err("内置基础钢琴音色不可删除".to_string());
        }
        if !TIMBRE_IDS.contains(&id) {
            return Err(format!("未知音色：{id}"));
        }
        let _guard = self.acquire(id)?;
        ensure_no_symlink_components(&self.midi_root, Path::new(id))?;
        let dir = self.midi_root.join(id);
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| format!("删除音色目录失败：{e}"))?;
        }
        Ok(inspect_timbre_status(&self.midi_root, id))
    }

    pub async fn download_timbre(
        &self,
        app: &AppHandle,
        id: &str,
        pack_id: &str,
        files: Vec<MidiTimbreDownloadFile>,
    ) -> Result<MidiTimbreStatus, String> {
        self.install(id, pack_id, files, |event| {
            let _ = app.emit("hsb://midi-timbre-progress", event);
        })
        .await
    }

    fn acquire(&self, id: &str) -> Result<ActiveGuard<'_>, String> {
        if !self
            .active_ids
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_owned())
        {
            return Err("该音色正在使用中".into());
        }
        Ok(ActiveGuard(&self.active_ids, id.to_owned()))
    }

    async fn install(
        &self,
        id: &str,
        pack_id: &str,
        files: Vec<MidiTimbreDownloadFile>,
        progress: impl Fn(MidiTimbreProgressEvent),
    ) -> Result<MidiTimbreStatus, String> {
        if !valid_download_pair(id, pack_id) {
            return Err(format!("不支持下载音色包：{id} ({pack_id})"));
        }
        validate_files(&files)?;
        let _guard = self.acquire(id)?;
        ensure_no_symlink_components(&self.midi_root, Path::new(id))?;
        fs::create_dir_all(&self.midi_root).map_err(|e| e.to_string())?;
        let staging = tempfile::Builder::new()
            .prefix(&format!("{id}.staging-"))
            .tempdir_in(&self.midi_root)
            .map_err(|e| e.to_string())?;
        let dest_dir = staging.path().to_owned();
        let mut sizes = HashMap::new();

        let total = files.len();
        let mut iter = files.iter().cloned().collect::<Vec<_>>().into_iter();
        let mut join_set = JoinSet::new();
        let mut completed = 0usize;
        let mut first_error: Option<String> = None;

        loop {
            while join_set.len() < DOWNLOAD_CONCURRENCY && first_error.is_none() {
                let Some(item) = iter.next() else {
                    break;
                };
                let dest_dir = dest_dir.clone();
                let resources_root = self.resources_root.clone();
                let upstream_origin = self.upstream_origin.clone();
                let client = self.client.clone();
                let pack = pack_id.to_string();
                join_set.spawn(async move {
                    fetch_and_verify_sample(
                        &client,
                        &upstream_origin,
                        &resources_root,
                        &dest_dir,
                        &pack,
                        &item,
                    )
                    .await
                    .map(|actual_bytes| (item.file, actual_bytes))
                });
            }
            let Some(joined) = join_set.join_next().await else {
                break;
            };
            match joined {
                Ok(Ok((file_name, actual_bytes))) => {
                    completed += 1;
                    sizes.insert(file_name.clone(), actual_bytes);
                    progress(MidiTimbreProgressEvent {
                        id: id.to_string(),
                        completed,
                        total,
                        current_file: file_name,
                    });
                }
                Ok(Err(err)) => {
                    if first_error.is_none() {
                        first_error = Some(err);
                    }
                }
                Err(err) => {
                    if first_error.is_none() {
                        first_error = Some(format!("下载任务异常：{err}"));
                    }
                }
            }
        }

        if let Some(err) = first_error {
            return Err(err);
        }

        let license_src = self
            .resources_root
            .join("samples")
            .join("instruments")
            .join(format!("{pack_id}-license.txt"));
        if license_src.is_file() {
            if let Ok(lic_bytes) = fs::read(&license_src) {
                let _ = write_bytes_atomic(&dest_dir.join("LICENSE.txt"), &lic_bytes);
            }
        }

        let manifest = MidiTimbreManifest {
            version: 1,
            id: id.to_string(),
            license: "CC0-1.0".to_string(),
            samples: files
                .into_iter()
                .map(|f| MidiTimbreManifestSample {
                    bytes: sizes[&f.file],
                    file: f.file,
                    root_note: f.root_note,
                    layer: f.layer,
                    sha256: f.sha256.to_ascii_lowercase(),
                })
                .collect(),
        };
        let manifest_bytes =
            serde_json::to_vec_pretty(&manifest).map_err(|e| format!("序列化音色清单失败：{e}"))?;
        write_bytes_atomic(&dest_dir.join("manifest.json"), &manifest_bytes)?;

        let (file_count, total_bytes) = verify_pack(&dest_dir, id).ok_or("音色包校验失败")?;
        let target = self.midi_root.join(id);
        let backup = tempfile::Builder::new()
            .prefix(&format!("{id}.backup-"))
            .tempdir_in(&self.midi_root)
            .map_err(|e| e.to_string())?;
        let old = backup.path().join("old");
        let replacing = target.exists();
        if replacing {
            fs::rename(&target, &old).map_err(|e| e.to_string())?;
        }
        if let Err(err) = fs::rename(&dest_dir, &target) {
            if replacing {
                if let Err(restore) = fs::rename(&old, &target) {
                    let recovery = backup.keep();
                    return Err(format!(
                        "安装失败：{err}；恢复失败：{restore}；备份：{}",
                        recovery.display()
                    ));
                }
            }
            return Err(err.to_string());
        }
        Ok(MidiTimbreStatus {
            id: id.into(),
            built_in: false,
            installed: true,
            file_count,
            total_bytes,
            dir_path: clean_display_path(&target),
        })
    }
}

async fn fetch_and_verify_sample(
    client: &ProxyAwareClientPool,
    upstream_origin: &Url,
    resources_root: &Path,
    dest_dir: &Path,
    pack_id: &str,
    item: &MidiTimbreDownloadFile,
) -> Result<u64, String> {
    let expected_sha = item.sha256.to_ascii_lowercase();
    let dest_file =
        join_rel_path(dest_dir, &item.file).ok_or_else(|| "音色文件路径非法".to_string())?;

    let local_res = resources_root
        .join("samples")
        .join("instruments")
        .join(pack_id);
    if let Some(res_file) = join_rel_path(&local_res, &item.file) {
        if fs::metadata(&res_file).is_ok_and(|m| m.is_file() && m.len() <= MAX_SAMPLE_BYTES as u64)
        {
            if let Ok(bytes) = fs::read(&res_file) {
                if sha256_hex(&bytes) == expected_sha {
                    write_bytes_atomic(&dest_file, &bytes)?;
                    return Ok(bytes.len() as u64);
                }
            }
        }
    }

    let url_path = format!(
        "/samples/instruments/{pack_id}/{}",
        encode_rel_url_path(&item.file)
    );
    let url = upstream_origin
        .join(&url_path)
        .map_err(|e| format!("构造音色下载地址失败：{e}"))?;
    let mut resp = client
        .send(|c| c.get(url))
        .await
        .map_err(|e| format!("下载音色 {} 失败：{e}", item.file))?;
    if !resp.status().is_success() {
        return Err(format!(
            "下载音色 {} 失败（HTTP {}）",
            item.file,
            resp.status().as_u16()
        ));
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_SAMPLE_BYTES as u64 {
            return Err(format!("音色文件 {} 超出大小限制", item.file));
        }
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取音色响应失败：{e}"))?
    {
        if chunk.len() > MAX_SAMPLE_BYTES - bytes.len() {
            return Err(format!("音色文件 {} 超出大小限制", item.file));
        }
        bytes.extend_from_slice(&chunk);
    }
    if sha256_hex(&bytes) != expected_sha {
        return Err(format!("音色文件 {} 校验和不一致", item.file));
    }

    write_bytes_atomic(&dest_file, &bytes)?;
    Ok(bytes.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn download_file(name: &str) -> MidiTimbreDownloadFile {
        MidiTimbreDownloadFile {
            file: name.into(),
            root_note: 60,
            layer: "single".into(),
            bytes: 0,
            sha256: sha256_hex(b"audio"),
        }
    }

    #[test]
    fn executable_root_must_be_writable() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        assert_eq!(
            choose_root(Some(tmp.path()), &data),
            tmp.path().join("MidiTimbres")
        );
        let blocked = tmp.path().join("blocked");
        fs::write(&blocked, b"").unwrap();
        assert_eq!(choose_root(Some(&blocked), &data), data.join("MidiTimbres"));
    }

    #[test]
    fn validates_file_count_and_case_insensitive_names() {
        let item = download_file("A.wav");
        assert!(validate_files(&[]).is_err());
        let files: Vec<_> = (0..64)
            .map(|i| download_file(&format!("{i}.wav")))
            .collect();
        assert!(validate_files(&files).is_ok());
        assert!(validate_files(&[files, vec![item.clone()]].concat()).is_err());
        assert!(validate_files(&[item, download_file("a.wav")]).is_err());
    }

    #[tokio::test]
    async fn staged_pack_replaces_only_after_verification_and_holds_exclusive_guard() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = MidiTimbreManager::new(
            tmp.path().join("packs"),
            tmp.path().into(),
            Url::parse("http://127.0.0.1:1").unwrap(),
        )
        .unwrap();
        let id = "violin";
        let pack = "vsco-violin";
        let src = tmp.path().join("samples/instruments").join(pack);
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("A.wav"), b"audio").unwrap();
        let target = mgr.midi_root.join(id);
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("old"), b"previous").unwrap();
        let err = mgr
            .install(
                id,
                pack,
                vec![download_file("A.wav"), download_file("B.wav")],
                |_| {},
            )
            .await;
        assert!(err.is_err());
        assert_eq!(fs::read(target.join("old")).unwrap(), b"previous");
        assert!(!target.join("A.wav").exists());
        assert_eq!(fs::read_dir(&mgr.midi_root).unwrap().count(), 1);
        mgr.install(id, pack, vec![download_file("A.wav")], |_| {
            assert!(mgr.delete_timbre(id).is_err());
        })
        .await
        .unwrap();
        assert!(!target.join("old").exists());
        let manifest: MidiTimbreManifest =
            serde_json::from_slice(&fs::read(target.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest.samples[0].bytes, 5);
        fs::write(target.join("A.wav"), b"x").unwrap();
        assert!(!inspect_timbre_status(&mgr.midi_root, id).installed);
        let guard = mgr.acquire(id).unwrap();
        assert!(mgr.delete_timbre(id).is_err());
        drop(guard);
        assert!(mgr.delete_timbre(id).is_ok());
    }

    #[test]
    fn ensures_builtin_piano_and_reports_statuses() {
        let tmp = tempfile::tempdir().unwrap();
        let resources_root = tmp.path().join("resources");
        let midi_root = tmp.path().join("MidiTimbres");
        let piano_src = resources_root.join("midi").join("piano");
        fs::create_dir_all(&piano_src).unwrap();

        let sample_bytes = b"fake-mp3-data";
        let manifest = MidiTimbreManifest {
            version: 1,
            id: "piano".to_string(),
            license: "CC0-1.0".to_string(),
            samples: vec![MidiTimbreManifestSample {
                file: "C4vH.mp3".to_string(),
                root_note: 60,
                layer: "single".to_string(),
                bytes: sample_bytes.len() as u64,
                sha256: sha256_hex(sample_bytes),
            }],
        };
        fs::write(piano_src.join("C4vH.mp3"), sample_bytes).unwrap();
        fs::write(piano_src.join("LICENSE.txt"), b"CC0 1.0").unwrap();
        fs::write(
            piano_src.join("manifest.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();

        let installed_dir = ensure_builtin_piano_installed(&resources_root, &midi_root).unwrap();
        assert!(installed_dir.join("C4vH.mp3").is_file());
        assert!(installed_dir.join("LICENSE.txt").is_file());
        assert!(installed_dir.join("manifest.json").is_file());

        let mgr = MidiTimbreManager::new(
            midi_root,
            resources_root,
            Url::parse("https://hitsoundbox.com").unwrap(),
        )
        .unwrap();
        fs::write(installed_dir.join("C4vH.mp3"), vec![0; sample_bytes.len()]).unwrap();
        assert!(!inspect_timbre_status(&mgr.midi_root, "piano").installed);
        ensure_builtin_piano_installed(&mgr.resources_root, &mgr.midi_root).unwrap();
        assert_eq!(
            fs::read(installed_dir.join("C4vH.mp3")).unwrap(),
            sample_bytes
        );
        let statuses = mgr.list_statuses();
        assert_eq!(statuses.len(), 4);
        assert!(statuses[0].built_in);
        assert!(statuses[0].installed);
        assert_eq!(statuses[0].file_count, 1);
        assert!(!statuses[1].installed);
    }

    #[test]
    fn refuses_deleting_builtin_piano_and_rejects_traversal_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let mgr = MidiTimbreManager::new(
            tmp.path().join("MidiTimbres"),
            tmp.path().join("resources"),
            Url::parse("https://hitsoundbox.com").unwrap(),
        )
        .unwrap();
        assert!(mgr.delete_timbre("piano").is_err());
        assert!(!is_safe_rel_path("../evil.wav"));
        assert!(!is_safe_rel_path("/abs/file.wav"));
        assert!(!is_safe_rel_path(r"a\b.wav"));
        assert!(is_safe_rel_path("black/ord/twang_e3_f_rr1.wav"));
    }

    #[test]
    fn deletes_downloaded_timbre_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let midi_root = tmp.path().join("MidiTimbres");
        let guitar_dir = midi_root.join("acoustic-guitar");
        fs::create_dir_all(&guitar_dir).unwrap();
        let sample_bytes = b"guitar-wav";
        let manifest = MidiTimbreManifest {
            version: 1,
            id: "acoustic-guitar".to_string(),
            license: "CC0-1.0".to_string(),
            samples: vec![MidiTimbreManifestSample {
                file: "E2.wav".to_string(),
                root_note: 40,
                layer: "single".to_string(),
                bytes: sample_bytes.len() as u64,
                sha256: sha256_hex(sample_bytes),
            }],
        };
        fs::write(guitar_dir.join("E2.wav"), sample_bytes).unwrap();
        fs::write(
            guitar_dir.join("manifest.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();

        let mgr = MidiTimbreManager::new(
            midi_root,
            tmp.path().join("resources"),
            Url::parse("https://hitsoundbox.com").unwrap(),
        )
        .unwrap();
        assert!(
            mgr.list_statuses()
                .into_iter()
                .find(|s| s.id == "acoustic-guitar")
                .unwrap()
                .installed
        );

        let after = mgr.delete_timbre("acoustic-guitar").unwrap();
        assert!(!after.installed);
        assert!(!guitar_dir.exists());
    }
}
