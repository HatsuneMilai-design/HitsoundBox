use crate::net_proxy::ProxyAwareClientPool;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use reqwest::header::{CONTENT_LENGTH, CONTENT_RANGE, LOCATION, RANGE};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::settings::BeatmapDownloadSourceMode;

pub const BEATMAP_DOWNLOAD_MAX_BYTES: u64 = 128 * 1024 * 1024;
pub const BEATMAP_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(90);
pub const BEATMAP_FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(8);
pub const BEATMAP_METADATA_TIMEOUT: Duration = Duration::from_secs(12);

const DEFAULT_USER_AGENT: &str = concat!("HitsoundBox/", env!("CARGO_PKG_VERSION"));
const PROBE_RANGE_BYTES: u64 = 256 * 1024; // 256 KiB first-chunk probe
const SEGMENTED_MIN_TOTAL_BYTES: u64 = 1024 * 1024; // >= 1 MiB uses IDM segmented engine
const LARGE_FILE_THRESHOLD_BYTES: u64 = 16 * 1024 * 1024; // > 16 MiB expands 4 -> 6 workers
const MIN_SPLIT_REMAINING_BYTES: u64 = 512 * 1024; // 512 KiB minimum dynamic split threshold
const SLOW_GRACE_PERIOD: Duration = Duration::from_secs(6);
const SLOW_SPEED_THRESHOLD_BPS: u64 = 32 * 1024; // < 32 KiB/s sustained for 6s -> switch mirror
const MAX_REDIRECTS: usize = 6;
const MAX_SEGMENT_RETRIES: usize = 3;
const PROGRESS_THROTTLE: Duration = Duration::from_millis(80);
const SPEED_WINDOW: Duration = Duration::from_millis(1500);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BeatmapDownloadSource {
    Sayobot,
    CloudRelay,
    OsuDirect,
}

impl BeatmapDownloadSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Sayobot => "sayobot",
            Self::CloudRelay => "cloud_relay",
            Self::OsuDirect => "osu_direct",
        }
    }

    pub fn display_label(&self) -> &'static str {
        match self {
            Self::Sayobot => "Sayo",
            Self::CloudRelay => "云端镜像",
            Self::OsuDirect => "osu.direct",
        }
    }

    pub fn supports_range(&self) -> bool {
        match self {
            Self::CloudRelay | Self::OsuDirect => true,
            // Verified live: Sayobot 25225 nodes return 503 with Range.
            Self::Sayobot => false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedBeatmapLink {
    pub url: String,
    pub set_id: Option<u64>,
    pub beatmap_id: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatmapDownloadProgressEvent {
    pub download_id: String,
    pub loaded: u64,
    pub total: Option<u64>,
    pub speed_bytes_per_sec: u64,
    pub source: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeatmapDownloadResult {
    pub import_url: String,
    pub filename: String,
    pub url: String,
    pub resolved_url: String,
    pub set_id: u64,
    pub beatmap_id: Option<u64>,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_notice: Option<String>,
}

#[derive(Clone, Debug)]
pub struct DownloadOutcome {
    pub bytes: Vec<u8>,
    pub filename: String,
    pub url: String,
    pub resolved_url: String,
    pub set_id: u64,
    pub beatmap_id: Option<u64>,
    pub source: BeatmapDownloadSource,
    pub fallback_notice: Option<String>,
}

pub struct BeatmapDownloadManager {
    client: ProxyAwareClientPool,
    active: Mutex<HashMap<String, Arc<CancellationToken>>>,
}

impl BeatmapDownloadManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            client: ProxyAwareClientPool::new(Arc::new(|builder| {
                builder
                    .redirect(reqwest::redirect::Policy::none())
                    .user_agent(DEFAULT_USER_AGENT)
                    .pool_max_idle_per_host(8)
                    .connect_timeout(BEATMAP_FIRST_BYTE_TIMEOUT)
            })),
            active: Mutex::new(HashMap::new()),
        })
    }

    pub fn client(&self) -> &ProxyAwareClientPool {
        &self.client
    }

    pub fn register(&self, download_id: &str) -> Arc<CancellationToken> {
        let cancel = Arc::new(CancellationToken::new());
        if let Ok(mut map) = self.active.lock() {
            if let Some(prev) = map.insert(download_id.to_string(), Arc::clone(&cancel)) {
                prev.cancel();
            }
        }
        cancel
    }

    pub fn cancel(&self, download_id: &str) {
        if let Ok(mut map) = self.active.lock() {
            if let Some(flag) = map.remove(download_id) {
                flag.cancel();
            }
        }
    }

    pub fn unregister(&self, download_id: &str, cancel: &Arc<CancellationToken>) {
        if let Ok(mut map) = self.active.lock() {
            if let Some(existing) = map.get(download_id) {
                if Arc::ptr_eq(existing, cancel) {
                    map.remove(download_id);
                }
            }
        }
    }
}

pub fn parse_beatmap_link(raw: &str) -> Result<ParsedBeatmapLink, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("请输入有效的 osu! 谱面链接".to_string());
    }
    let url = Url::parse(trimmed).map_err(|_| "请输入有效的 osu! 谱面链接".to_string())?;
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if !matches!(
        host.as_str(),
        "osu.ppy.sh" | "www.osu.ppy.sh" | "old.ppy.sh"
    ) || !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err("请输入有效的 osu! 谱面链接".to_string());
    }

    let path = url.path().trim_end_matches('/');
    if let Some(rest) = path
        .strip_prefix("/beatmapsets/")
        .or_else(|| path.strip_prefix("/s/"))
    {
        let set_id = parse_positive_id(rest)?;
        let beatmap_id = url
            .fragment()
            .and_then(|f| f.strip_prefix("osu/"))
            .and_then(|s| parse_positive_id(s).ok());
        let normalized = match beatmap_id {
            Some(bid) => format!("https://osu.ppy.sh/beatmapsets/{set_id}#osu/{bid}"),
            None => format!("https://osu.ppy.sh/beatmapsets/{set_id}"),
        };
        return Ok(ParsedBeatmapLink {
            url: normalized,
            set_id: Some(set_id),
            beatmap_id,
        });
    }

    if let Some(rest) = path
        .strip_prefix("/beatmaps/")
        .or_else(|| path.strip_prefix("/b/"))
    {
        let beatmap_id = parse_positive_id(rest)?;
        return Ok(ParsedBeatmapLink {
            url: format!("https://osu.ppy.sh/beatmaps/{beatmap_id}"),
            set_id: None,
            beatmap_id: Some(beatmap_id),
        });
    }

    Err("请输入有效的 osu! 谱面链接".to_string())
}

fn parse_positive_id(raw: &str) -> Result<u64, String> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return Err("请输入有效的 osu! 谱面链接".to_string());
    }
    let id = raw
        .parse::<u64>()
        .map_err(|_| "请输入有效的 osu! 谱面链接".to_string())?;
    if id == 0 || id > 9_007_199_254_740_991 {
        return Err("请输入有效的 osu! 谱面链接".to_string());
    }
    Ok(id)
}

pub fn build_source_plan(mode: BeatmapDownloadSourceMode) -> Vec<BeatmapDownloadSource> {
    match mode {
        BeatmapDownloadSourceMode::Auto => vec![
            BeatmapDownloadSource::Sayobot,
            BeatmapDownloadSource::CloudRelay,
            BeatmapDownloadSource::OsuDirect,
        ],
        BeatmapDownloadSourceMode::CloudRelayFirst => vec![
            BeatmapDownloadSource::CloudRelay,
            BeatmapDownloadSource::Sayobot,
            BeatmapDownloadSource::OsuDirect,
        ],
        BeatmapDownloadSourceMode::OsuDirectFirst => vec![
            BeatmapDownloadSource::OsuDirect,
            BeatmapDownloadSource::CloudRelay,
            BeatmapDownloadSource::Sayobot,
        ],
    }
}

fn is_single_subdomain_label(label: &str) -> bool {
    !label.is_empty()
        && !label.contains('.')
        && label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn is_trusted_source_url(source: BeatmapDownloadSource, url: &Url, set_id: u64) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    match source {
        BeatmapDownloadSource::CloudRelay => {
            host == "live.hitsoundbox.com"
                && url.port().is_none()
                && url.path() == format!("/api/mirror/beatmapsets/{set_id}")
        }
        BeatmapDownloadSource::OsuDirect => {
            if host == "osu.direct" && url.port().is_none() {
                return url.path() == format!("/api/d/{set_id}");
            }
            if host == "storage.osu.direct" && url.port().is_none() {
                if let Some(raw_name) = url
                    .path()
                    .strip_prefix("/osudirect/osz/")
                    .or_else(|| url.path().strip_prefix("/osudirect/oszn/"))
                {
                    if !raw_name.contains('/') {
                        let decoded =
                            percent_encoding::percent_decode_str(raw_name).decode_utf8_lossy();
                        return decoded.starts_with(&format!("{set_id} "))
                            || decoded == format!("{set_id}.osz");
                    }
                }
            }
            false
        }
        BeatmapDownloadSource::Sayobot => {
            if host == "txy1.sayobot.cn" && url.port().is_none() {
                return url.path() == format!("/beatmaps/download/novideo/{set_id}");
            }
            if url.port() == Some(25225) {
                if let Some(label) = host.strip_suffix(".sayobot.cn") {
                    if is_single_subdomain_label(label) {
                        let segs: Vec<&str> = url.path().split('/').collect();
                        return segs.len() == 5
                            && segs[0].is_empty()
                            && segs[1] == "beatmaps"
                            && segs[2].bytes().all(|b| b.is_ascii_digit())
                            && !segs[2].is_empty()
                            && segs[3].bytes().all(|b| b.is_ascii_digit())
                            && !segs[3].is_empty()
                            && segs[4] == "novideo";
                    }
                }
            }
            false
        }
    }
}

pub fn validate_zip_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 22 {
        return Err("下载内容不是有效的 .osz".to_string());
    }
    if u32::from_le_bytes(bytes[0..4].try_into().unwrap()) != 0x0403_4b50 {
        return Err("下载内容不是有效的 .osz".to_string());
    }
    let tail_offset = bytes.len().saturating_sub(65_557);
    let tail = &bytes[tail_offset..];
    let mut eocd_pos = None;
    for i in (0..=tail.len() - 22).rev() {
        if u32::from_le_bytes(tail[i..i + 4].try_into().unwrap()) == 0x0605_4b50 {
            let comment_len = u16::from_le_bytes(tail[i + 20..i + 22].try_into().unwrap()) as usize;
            if i + 22 + comment_len == tail.len() {
                eocd_pos = Some(i);
                break;
            }
        }
    }
    let end = eocd_pos.ok_or_else(|| "下载内容不是有效的 .osz".to_string())?;
    let disk = u16::from_le_bytes(tail[end + 4..end + 6].try_into().unwrap());
    let cd_disk = u16::from_le_bytes(tail[end + 6..end + 8].try_into().unwrap());
    let disk_entries = u16::from_le_bytes(tail[end + 8..end + 10].try_into().unwrap());
    let total_entries = u16::from_le_bytes(tail[end + 10..end + 12].try_into().unwrap());
    let cd_size = u32::from_le_bytes(tail[end + 12..end + 16].try_into().unwrap()) as usize;
    let cd_offset = u32::from_le_bytes(tail[end + 16..end + 20].try_into().unwrap()) as usize;
    if disk != 0
        || cd_disk != 0
        || total_entries == 0
        || total_entries == 0xffff
        || disk_entries != total_entries
        || cd_size < 46
        || cd_offset.saturating_add(cd_size) > tail_offset + end
    {
        return Err("下载内容不是有效的 .osz".to_string());
    }
    if bytes.len() < cd_offset + 4
        || u32::from_le_bytes(bytes[cd_offset..cd_offset + 4].try_into().unwrap()) != 0x0201_4b50
    {
        return Err("下载内容不是有效的 .osz".to_string());
    }
    Ok(())
}

pub fn parse_content_range(header: &str) -> Option<(u64, u64, u64)> {
    let rest = header.trim().strip_prefix("bytes ")?;
    let (range_part, total_part) = rest.split_once('/')?;
    let (start_s, end_s) = range_part.split_once('-')?;
    let start = start_s.trim().parse::<u64>().ok()?;
    let end = end_s.trim().parse::<u64>().ok()?;
    let total = total_part.trim().parse::<u64>().ok()?;
    if start <= end && end < total {
        Some((start, end, total))
    } else {
        None
    }
}

#[derive(Debug)]
enum SourceAttemptError {
    Cancelled,
    NotFound,
    TooLarge,
    InvalidArchive,
    TooSlow,
    RepresentationChanged,
    Retryable(String),
}

impl SourceAttemptError {
    fn user_message(&self) -> String {
        match self {
            Self::Cancelled => "已取消调取".to_string(),
            Self::NotFound => "未找到可下载的谱面".to_string(),
            Self::TooLarge => "谱面包超过 128 MiB".to_string(),
            Self::InvalidArchive => "下载内容不是有效的 .osz".to_string(),
            Self::RepresentationChanged => "谱面文件已更新".to_owned(),
            Self::TooSlow => "当前下载源过慢，请重试".to_string(),
            Self::Retryable(msg) => msg.clone(),
        }
    }
}

struct SpeedTracker {
    started_at: Instant,
    samples: VecDeque<(Instant, u64)>,
    last_emit: Instant,
}

impl SpeedTracker {
    fn new() -> Self {
        let now = Instant::now();
        Self {
            started_at: now,
            samples: VecDeque::new(),
            last_emit: now - PROGRESS_THROTTLE,
        }
    }

    fn record_and_maybe_emit(&mut self, loaded: u64, force: bool) -> (Option<u64>, bool) {
        let now = Instant::now();
        self.samples.push_back((now, loaded));
        while let Some(&(t, _)) = self.samples.front() {
            if now.duration_since(t) > SPEED_WINDOW {
                self.samples.pop_front();
            } else {
                break;
            }
        }
        let elapsed_total = now.duration_since(self.started_at);
        let avg_bps = if elapsed_total.as_secs_f64() > 0.1 {
            (loaded as f64 / elapsed_total.as_secs_f64()) as u64
        } else {
            u64::MAX
        };
        let is_too_slow = elapsed_total >= SLOW_GRACE_PERIOD && avg_bps < SLOW_SPEED_THRESHOLD_BPS;

        if !force && now.duration_since(self.last_emit) < PROGRESS_THROTTLE {
            return (None, is_too_slow);
        }
        self.last_emit = now;
        let speed = if let (Some(&(t0, b0)), Some(&(t1, b1))) =
            (self.samples.front(), self.samples.back())
        {
            let elapsed = t1.duration_since(t0).as_secs_f64();
            if elapsed >= 0.05 && b1 >= b0 {
                ((b1 - b0) as f64 / elapsed) as u64
            } else {
                0
            }
        } else {
            0
        };
        (Some(speed), is_too_slow)
    }
}

struct Segment {
    id: usize,
    start: u64,
    current: AtomicU64,
    end: AtomicU64,
    active: bool,
    done: bool,
    retries: usize,
}

struct SegmentScheduler {
    segments: Vec<Arc<Segment>>,
    completed_chunks: BTreeMap<u64, Vec<u8>>,
    next_id: usize,
    max_workers: usize,
    active_workers: usize,
}

impl SegmentScheduler {
    fn new(probe_end: u64, total: u64, initial_workers: usize) -> Self {
        let mut sched = Self {
            segments: Vec::new(),
            completed_chunks: BTreeMap::new(),
            next_id: 0,
            max_workers: initial_workers.max(1),
            active_workers: 0,
        };
        let remaining_start = probe_end + 1;
        if remaining_start < total {
            let remaining = total - remaining_start;
            let count =
                (remaining / MIN_SPLIT_REMAINING_BYTES).clamp(1, initial_workers as u64) as usize;
            let chunk = remaining / (count as u64);
            let mut cursor = remaining_start;
            for i in 0..count {
                let end = if i + 1 == count {
                    total - 1
                } else {
                    (cursor + chunk - 1).min(total - 1)
                };
                sched.push_segment(cursor, end);
                cursor = end + 1;
            }
        }
        sched
    }

    fn push_segment(&mut self, start: u64, end: u64) -> Arc<Segment> {
        let seg = Arc::new(Segment {
            id: self.next_id,
            start,
            current: AtomicU64::new(start),
            end: AtomicU64::new(end),
            active: false,
            done: false,
            retries: 0,
        });
        self.next_id += 1;
        self.segments.push(Arc::clone(&seg));
        seg
    }

    fn claim_work(&mut self) -> Option<Arc<Segment>> {
        if self.active_workers >= self.max_workers {
            return None;
        }
        for idx in 0..self.segments.len() {
            if !self.segments[idx].active && !self.segments[idx].done {
                if let Some(seg) = Arc::get_mut(&mut self.segments[idx]) {
                    seg.active = true;
                } else {
                    let existing = &self.segments[idx];
                    let replacement = Arc::new(Segment {
                        id: existing.id,
                        start: existing.current.load(Ordering::Acquire),
                        current: AtomicU64::new(existing.current.load(Ordering::Acquire)),
                        end: AtomicU64::new(existing.end.load(Ordering::Acquire)),
                        active: true,
                        done: false,
                        retries: existing.retries,
                    });
                    self.segments[idx] = replacement;
                }
                self.active_workers += 1;
                return Some(Arc::clone(&self.segments[idx]));
            }
        }

        let mut best_idx: Option<usize> = None;
        let mut best_rem: u64 = 0;
        for (idx, seg) in self.segments.iter().enumerate() {
            if !seg.active || seg.done {
                continue;
            }
            let cur = seg.current.load(Ordering::Acquire);
            let end = seg.end.load(Ordering::Acquire);
            if end >= cur {
                let rem = end - cur + 1;
                if rem >= MIN_SPLIT_REMAINING_BYTES && rem > best_rem {
                    best_rem = rem;
                    best_idx = Some(idx);
                }
            }
        }

        let victim_idx = best_idx?;
        let victim = &self.segments[victim_idx];
        let cur = victim.current.load(Ordering::Acquire);
        let old_end = victim.end.load(Ordering::Acquire);
        if old_end <= cur {
            return None;
        }
        let rem = old_end - cur + 1;
        if rem < MIN_SPLIT_REMAINING_BYTES {
            return None;
        }
        let raw_mid = cur + rem / 2;
        let mid = raw_mid.div_ceil(4096) * 4096;
        if mid <= cur || mid > old_end {
            return None;
        }
        victim.end.store(mid - 1, Ordering::Release);

        let new_seg = Arc::new(Segment {
            id: self.next_id,
            start: mid,
            current: AtomicU64::new(mid),
            end: AtomicU64::new(old_end),
            active: true,
            done: false,
            retries: 0,
        });
        self.next_id += 1;
        self.segments.push(Arc::clone(&new_seg));
        self.active_workers += 1;
        Some(new_seg)
    }

    fn finish_segment(&mut self, seg_id: usize, start: u64, data: Vec<u8>) {
        self.active_workers = self.active_workers.saturating_sub(1);
        if !data.is_empty() {
            self.completed_chunks.insert(start, data);
        }
        if let Some(pos) = self.segments.iter().position(|s| s.id == seg_id) {
            let old = &self.segments[pos];
            self.segments[pos] = Arc::new(Segment {
                id: old.id,
                start: old.start,
                current: AtomicU64::new(old.current.load(Ordering::Acquire)),
                end: AtomicU64::new(old.end.load(Ordering::Acquire)),
                active: false,
                done: true,
                retries: old.retries,
            });
        }
    }

    fn requeue_segment(
        &mut self,
        seg_id: usize,
        start: u64,
        data: Vec<u8>,
        throttle: bool,
        reason: &str,
    ) -> Result<(), SourceAttemptError> {
        let seg = &self.segments[seg_id];
        let next = start + data.len() as u64;
        // Another worker may have claimed the tail while this request was awaiting I/O.
        let end = seg.end.load(Ordering::Acquire);
        if next > end {
            self.finish_segment(seg_id, start, data);
            return Ok(());
        }
        self.active_workers -= 1;
        if seg.retries >= MAX_SEGMENT_RETRIES {
            return Err(SourceAttemptError::Retryable(reason.to_owned()));
        }
        if !data.is_empty() {
            self.completed_chunks.insert(start, data);
        }
        if throttle {
            self.max_workers = (self.max_workers / 2).max(1);
        }
        self.segments[seg_id] = Arc::new(Segment {
            id: seg_id,
            start: next,
            current: AtomicU64::new(next),
            end: AtomicU64::new(end),
            active: false,
            done: false,
            retries: seg.retries + 1,
        });
        Ok(())
    }

    fn assemble(
        self,
        probe_bytes: Vec<u8>,
        expected_total: u64,
    ) -> Result<Vec<u8>, SourceAttemptError> {
        let mut out = Vec::with_capacity(expected_total as usize);
        out.extend_from_slice(&probe_bytes);
        for (start, chunk) in self.completed_chunks {
            let cur_len = out.len() as u64;
            if start != cur_len || chunk.len() as u64 > expected_total.saturating_sub(cur_len) {
                return Err(SourceAttemptError::Retryable("谱面分片不完整".to_string()));
            }
            out.extend_from_slice(&chunk);
        }
        if out.len() as u64 != expected_total {
            return Err(SourceAttemptError::Retryable(
                "谱面下载不完整，请重试".to_string(),
            ));
        }
        Ok(out)
    }
}

type ProgressCallback = Arc<dyn Fn(u64, Option<u64>, u64, BeatmapDownloadSource) + Send + Sync>;

async fn download_until_idle<F>(
    cancel: &CancellationToken,
    on_progress: ProgressCallback,
    start: impl FnOnce(ProgressCallback) -> F,
) -> Result<Vec<u8>, SourceAttemptError>
where
    F: std::future::Future<Output = Result<Vec<u8>, SourceAttemptError>>,
{
    let (progress, mut ticks) = tokio::sync::watch::channel(());
    let attempt = start(Arc::new(move |loaded, total, speed, source| {
        if loaded > 0 {
            progress.send_replace(());
        }
        on_progress(loaded, total, speed, source);
    }));
    tokio::pin!(attempt);
    let idle = tokio::time::sleep(BEATMAP_DOWNLOAD_TIMEOUT);
    tokio::pin!(idle);
    loop {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(SourceAttemptError::Cancelled),
            result = &mut attempt => return result,
            Ok(()) = ticks.changed() => idle.as_mut().reset(tokio::time::Instant::now() + BEATMAP_DOWNLOAD_TIMEOUT),
            _ = &mut idle => return Err(SourceAttemptError::Retryable("调取超时，请重试".to_owned())),
        }
    }
}

pub async fn download_beatmap_archive<F>(
    client: &ProxyAwareClientPool,
    raw_url: &str,
    mode: BeatmapDownloadSourceMode,
    cancel: Arc<CancellationToken>,
    on_progress: F,
) -> Result<DownloadOutcome, String>
where
    F: Fn(u64, Option<u64>, u64, BeatmapDownloadSource) + Send + Sync + 'static,
{
    let parsed = parse_beatmap_link(raw_url)?;
    if cancel.is_cancelled() {
        return Err("已取消调取".to_string());
    }

    let task = client.new_task_scope();
    let client = &task;
    let plan = build_source_plan(mode);

    let resolved = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err("已取消调取".to_string()),
        result = resolve_beatmap_target(client, &parsed, mode, &cancel) => result?,
    };
    let set_id = resolved
        .set_id
        .ok_or_else(|| "无法解析该谱面链接，请检查后重试".to_string())?;

    let on_progress: Arc<dyn Fn(u64, Option<u64>, u64, BeatmapDownloadSource) + Send + Sync> =
        Arc::new(on_progress);
    let mut slow_fallback_from: Option<BeatmapDownloadSource> = None;
    let mut last_err: Option<SourceAttemptError> = None;

    for (idx, &source) in plan.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err("已取消调取".to_string());
        }
        let has_next_fallback = idx + 1 < plan.len();
        let res = download_until_idle(&cancel, Arc::clone(&on_progress), |progress| {
            download_from_source(
                client,
                source,
                set_id,
                has_next_fallback,
                Arc::clone(&cancel),
                progress,
            )
        })
        .await;

        match res {
            Ok(bytes) => {
                if validate_zip_bytes(&bytes).is_err() {
                    if has_next_fallback {
                        last_err = Some(SourceAttemptError::InvalidArchive);
                        continue;
                    }
                    return Err("下载内容不是有效的 .osz".to_string());
                }
                let fallback_notice = slow_fallback_from.map(|prev| {
                    format!(
                        "{} 速度较慢，已自动切换至 {} 下载",
                        prev.display_label(),
                        source.display_label()
                    )
                });
                return Ok(DownloadOutcome {
                    bytes,
                    filename: format!("{set_id}.osz"),
                    url: parsed.url.clone(),
                    resolved_url: resolved.url,
                    set_id,
                    beatmap_id: resolved.beatmap_id,
                    source,
                    fallback_notice,
                });
            }
            Err(SourceAttemptError::Cancelled) => {
                return Err("已取消调取".to_string());
            }
            Err(SourceAttemptError::TooLarge) => {
                return Err("谱面包超过 128 MiB".to_string());
            }
            Err(err) => {
                if has_next_fallback && matches!(err, SourceAttemptError::TooSlow) {
                    slow_fallback_from.get_or_insert(source);
                }
                last_err = Some(err);
            }
        }
    }

    Err(last_err
        .map(|e| e.user_message())
        .unwrap_or_else(|| "无法连接谱面下载源，请重试".to_string()))
}

async fn resolve_beatmap_target(
    client: &ProxyAwareClientPool,
    parsed: &ParsedBeatmapLink,
    mode: BeatmapDownloadSourceMode,
    cancel: &Arc<CancellationToken>,
) -> Result<ParsedBeatmapLink, String> {
    if parsed.set_id.is_some() {
        return Ok(parsed.clone());
    }
    let beatmap_id = parsed
        .beatmap_id
        .ok_or_else(|| "无法解析该谱面链接，请检查后重试".to_string())?;

    let order = build_source_plan(mode);

    for provider in order {
        if cancel.is_cancelled() {
            return Err("已取消调取".to_string());
        }
        let found = match provider {
            BeatmapDownloadSource::Sayobot => {
                lookup_set_id_via_sayobot(client, beatmap_id, cancel).await
            }
            BeatmapDownloadSource::CloudRelay => {
                lookup_set_id_via_cloud_relay(client, beatmap_id, cancel).await
            }
            BeatmapDownloadSource::OsuDirect => {
                lookup_set_id_via_osu_direct(client, beatmap_id, cancel).await
            }
        };
        if cancel.is_cancelled() {
            return Err("已取消调取".to_string());
        }
        if let Some(set_id) = found {
            return parse_beatmap_link(&format!(
                "https://osu.ppy.sh/beatmapsets/{set_id}#osu/{beatmap_id}"
            ));
        }
    }

    Err("无法解析该谱面链接，请检查后重试".to_string())
}

const MAX_MIRROR_METADATA_BYTES: usize = 1024 * 1024;

async fn read_mirror_metadata(
    mut response: reqwest::Response,
    cancel: &CancellationToken,
) -> Option<serde_json::Value> {
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|n| n > MAX_MIRROR_METADATA_BYTES as u64)
    {
        return None;
    }
    let bytes = tokio::time::timeout(BEATMAP_METADATA_TIMEOUT, async {
        let mut bytes = Vec::new();
        while !cancel.is_cancelled() {
            let Some(chunk) = response.chunk().await.ok()? else {
                return Some(bytes);
            };
            if chunk.len() > MAX_MIRROR_METADATA_BYTES - bytes.len() {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        None
    })
    .await
    .ok()??;
    serde_json::from_slice(&bytes).ok()
}

async fn lookup_set_id_via_cloud_relay(
    client: &ProxyAwareClientPool,
    beatmap_id: u64,
    cancel: &Arc<CancellationToken>,
) -> Option<u64> {
    if cancel.is_cancelled() {
        return None;
    }
    let url = format!("https://live.hitsoundbox.com/api/mirror/beatmaps/{beatmap_id}");
    let res = tokio::time::timeout(
        BEATMAP_METADATA_TIMEOUT,
        client.send(|c| c.get(&url).header("X-HSB-Client", "desktop")),
    )
    .await
    .ok()?
    .ok()?;
    let json = read_mirror_metadata(res, cancel).await?;
    let sid = json.get("beatmapsetId")?.as_u64()?;
    if sid > 0 {
        Some(sid)
    } else {
        None
    }
}

async fn lookup_set_id_via_osu_direct(
    client: &ProxyAwareClientPool,
    beatmap_id: u64,
    cancel: &Arc<CancellationToken>,
) -> Option<u64> {
    if cancel.is_cancelled() {
        return None;
    }
    let url = format!("https://osu.direct/api/v2/b/{beatmap_id}");
    let res = tokio::time::timeout(BEATMAP_METADATA_TIMEOUT, client.send(|c| c.get(&url)))
        .await
        .ok()?
        .ok()?;
    let json = read_mirror_metadata(res, cancel).await?;
    let sid = json.get("beatmapset_id")?.as_u64()?;
    let bid = json.get("id").and_then(|v| v.as_u64());
    if sid > 0 && (bid.is_none() || bid == Some(beatmap_id)) {
        Some(sid)
    } else {
        None
    }
}

async fn lookup_set_id_via_sayobot(
    client: &ProxyAwareClientPool,
    beatmap_id: u64,
    cancel: &Arc<CancellationToken>,
) -> Option<u64> {
    if cancel.is_cancelled() {
        return None;
    }
    let url = format!("https://api.sayobot.cn/v2/beatmapinfo?K={beatmap_id}&T=1");
    let res = tokio::time::timeout(BEATMAP_METADATA_TIMEOUT, client.send(|c| c.get(&url)))
        .await
        .ok()?
        .ok()?;
    let json = read_mirror_metadata(res, cancel).await?;
    if json.get("status")?.as_i64()? != 0 {
        return None;
    }
    let data = json.get("data")?;
    let sid = data.get("sid")?.as_u64()?;
    let diffs = data.get("bid_data")?.as_array()?;
    let has_bid = diffs
        .iter()
        .any(|d| d.get("bid").and_then(|v| v.as_u64()) == Some(beatmap_id));
    if sid > 0 && has_bid {
        Some(sid)
    } else {
        None
    }
}

fn entry_url_for(source: BeatmapDownloadSource, set_id: u64) -> Url {
    let raw = match source {
        BeatmapDownloadSource::Sayobot => {
            format!("https://txy1.sayobot.cn/beatmaps/download/novideo/{set_id}")
        }
        BeatmapDownloadSource::CloudRelay => {
            format!("https://live.hitsoundbox.com/api/mirror/beatmapsets/{set_id}")
        }
        BeatmapDownloadSource::OsuDirect => {
            format!("https://osu.direct/api/d/{set_id}?noVideo=1")
        }
    };
    Url::parse(&raw).expect("static mirror URL template with numeric set_id is always valid")
}

async fn send_following_redirects(
    client: &ProxyAwareClientPool,
    source: BeatmapDownloadSource,
    set_id: u64,
    start_url: Url,
    range_header: Option<String>,
    cancel: &Arc<CancellationToken>,
) -> Result<(reqwest::Response, Url), SourceAttemptError> {
    let mut current = start_url;
    for _ in 0..=MAX_REDIRECTS {
        if cancel.is_cancelled() {
            return Err(SourceAttemptError::Cancelled);
        }
        if !is_trusted_source_url(source, &current, set_id) {
            return Err(SourceAttemptError::Retryable("下载来源异常".to_string()));
        }
        let request = client.send(|c| {
            let mut req = c.get(current.clone());
            if matches!(source, BeatmapDownloadSource::CloudRelay) {
                req = req.header("X-HSB-Client", "desktop");
            }
            if let Some(ref range) = range_header {
                req = req
                    .header(RANGE, range)
                    .header(reqwest::header::ACCEPT_ENCODING, "identity");
            }

            req
        });
        let res = tokio::time::timeout(BEATMAP_FIRST_BYTE_TIMEOUT, request)
            .await
            .map_err(|_| SourceAttemptError::Retryable("下载源响应超时".to_string()))?
            .map_err(|_| SourceAttemptError::Retryable("无法连接谱面下载源".to_string()))?;

        if res.status().is_redirection() {
            let Some(loc) = res.headers().get(LOCATION).and_then(|v| v.to_str().ok()) else {
                return Err(SourceAttemptError::Retryable("下载来源异常".to_string()));
            };
            current = current
                .join(loc)
                .map_err(|_| SourceAttemptError::Retryable("下载来源异常".to_string()))?;
            continue;
        }
        return Ok((res, current));
    }
    Err(SourceAttemptError::Retryable(
        "下载重定向次数过多".to_string(),
    ))
}

fn strong_etag(headers: &reqwest::header::HeaderMap) -> Option<&str> {
    let mut values = headers.get_all(reqwest::header::ETAG).iter();
    let tag = values.next()?.to_str().ok()?;
    if values.next().is_some()
        || tag.len() < 2
        || !tag.starts_with('"')
        || !tag.ends_with('"')
        || !tag[1..tag.len() - 1]
            .bytes()
            .all(|b| b == 0x21 || (0x23..=0x7e).contains(&b))
    {
        return None;
    }
    Some(tag)
}

async fn download_from_source(
    client: &ProxyAwareClientPool,
    source: BeatmapDownloadSource,
    set_id: u64,
    abort_if_too_slow: bool,
    cancel: Arc<CancellationToken>,
    on_progress: Arc<dyn Fn(u64, Option<u64>, u64, BeatmapDownloadSource) + Send + Sync>,
) -> Result<Vec<u8>, SourceAttemptError> {
    let entry_url = entry_url_for(source, set_id);
    let probe_range = if source.supports_range() {
        Some(format!("bytes=0-{}", PROBE_RANGE_BYTES - 1))
    } else {
        None
    };

    let probe = send_following_redirects(
        client,
        source,
        set_id,
        entry_url.clone(),
        probe_range,
        &cancel,
    )
    .await?;

    let full = send_following_redirects(client, source, set_id, entry_url, None, &cancel);
    finish_source_download(
        client,
        source,
        probe,
        full,
        abort_if_too_slow,
        cancel.clone(),
        on_progress,
    )
    .await
}

async fn finish_source_download(
    client: &ProxyAwareClientPool,
    source: BeatmapDownloadSource,
    (mut res, final_url): (reqwest::Response, Url),
    full: impl std::future::Future<Output = Result<(reqwest::Response, Url), SourceAttemptError>>,
    abort_if_too_slow: bool,
    cancel: Arc<CancellationToken>,
    on_progress: Arc<dyn Fn(u64, Option<u64>, u64, BeatmapDownloadSource) + Send + Sync>,
) -> Result<Vec<u8>, SourceAttemptError> {
    let status = res.status();
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(SourceAttemptError::Retryable(
            "调取过于频繁，请稍后重试".to_string(),
        ));
    }
    if status == StatusCode::NOT_FOUND {
        return Err(SourceAttemptError::NotFound);
    }
    if !status.is_success() {
        return Err(SourceAttemptError::Retryable(format!(
            "谱面调取失败 (HTTP {})",
            status.as_u16()
        )));
    }

    let speed_tracker = Arc::new(Mutex::new(SpeedTracker::new()));

    if status == StatusCode::PARTIAL_CONTENT {
        let etag = strong_etag(res.headers()).map(str::to_owned);
        if let Some((start, end, total)) = res
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range)
        {
            if start == 0 {
                if total > BEATMAP_DOWNLOAD_MAX_BYTES {
                    return Err(SourceAttemptError::TooLarge);
                }
                if total < 22 {
                    return Err(SourceAttemptError::InvalidArchive);
                }
                let expected_probe_len = (end - start + 1) as usize;
                let mut probe_bytes = Vec::with_capacity(expected_probe_len);
                on_progress(0, Some(total), 0, source);

                while let Some(chunk) = read_chunk_bounded(&mut res, &cancel).await? {
                    if chunk.len() > expected_probe_len - probe_bytes.len() {
                        return Err(SourceAttemptError::Retryable(
                            "首段响应长度不匹配".to_string(),
                        ));
                    }
                    probe_bytes.extend_from_slice(&chunk);
                    let loaded = probe_bytes.len() as u64;
                    if loaded > BEATMAP_DOWNLOAD_MAX_BYTES {
                        return Err(SourceAttemptError::TooLarge);
                    }
                    if probe_bytes.len() >= 4
                        && u32::from_le_bytes(probe_bytes[0..4].try_into().unwrap()) != 0x0403_4b50
                    {
                        return Err(SourceAttemptError::InvalidArchive);
                    }
                    if let Ok(mut st) = speed_tracker.lock() {
                        let (spd, too_slow) = st.record_and_maybe_emit(loaded, false);
                        if let Some(s) = spd {
                            on_progress(loaded, Some(total), s, source);
                        }
                        if abort_if_too_slow && too_slow {
                            return Err(SourceAttemptError::TooSlow);
                        }
                    }
                }
                if probe_bytes.len() as u64 != end + 1 {
                    return Err(SourceAttemptError::Retryable("首段下载不完整".to_string()));
                }
                if end + 1 == total {
                    on_progress(total, Some(total), 0, source);
                    return Ok(probe_bytes);
                }

                let initial_workers = if total < SEGMENTED_MIN_TOTAL_BYTES {
                    1
                } else if total > LARGE_FILE_THRESHOLD_BYTES {
                    6
                } else {
                    4
                };

                if let Some(etag) = etag {
                    let result = run_idm_segmented_download(
                        client,
                        source,
                        final_url,
                        etag,
                        probe_bytes,
                        end,
                        total,
                        initial_workers,
                        abort_if_too_slow,
                        cancel.clone(),
                        speed_tracker.clone(),
                        on_progress.clone(),
                    )
                    .await;
                    if !matches!(result, Err(SourceAttemptError::RepresentationChanged)) {
                        return result;
                    }
                }
            } else {
                return Err(SourceAttemptError::Retryable("首段范围无效".into()));
            }
        } else {
            return Err(SourceAttemptError::Retryable("首段范围无效".into()));
        }
        // Without a stable representation, discard *all* bytes and fetch a single response.
        drop(res);
        (res, _) = full.await?;
        if res.status() != StatusCode::OK {
            return Err(SourceAttemptError::Retryable("无法重新完整下载谱面".into()));
        }
        *speed_tracker.lock().unwrap_or_else(|e| e.into_inner()) = SpeedTracker::new();
        speed_tracker.clear_poison();
    }

    let declared_total = res
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&n| n > 0);
    if let Some(size) = declared_total {
        if size > BEATMAP_DOWNLOAD_MAX_BYTES {
            return Err(SourceAttemptError::TooLarge);
        }
    }
    let mut total = declared_total;
    let mut out =
        Vec::with_capacity(declared_total.unwrap_or(64 * 1024).min(8 * 1024 * 1024) as usize);
    on_progress(0, total, 0, source);

    while let Some(chunk) = read_chunk_bounded(&mut res, &cancel).await? {
        out.extend_from_slice(&chunk);
        let loaded = out.len() as u64;
        if loaded > BEATMAP_DOWNLOAD_MAX_BYTES {
            return Err(SourceAttemptError::TooLarge);
        }
        if out.len() >= 4 && u32::from_le_bytes(out[0..4].try_into().unwrap()) != 0x0403_4b50 {
            return Err(SourceAttemptError::InvalidArchive);
        }
        if let Some(t) = total {
            if loaded > t {
                total = None;
            }
        }
        if let Ok(mut st) = speed_tracker.lock() {
            let (spd, too_slow) = st.record_and_maybe_emit(loaded, false);
            if let Some(s) = spd {
                on_progress(loaded, total, s, source);
            }
            if abort_if_too_slow && too_slow {
                return Err(SourceAttemptError::TooSlow);
            }
        }
    }
    if cancel.is_cancelled() {
        return Err(SourceAttemptError::Cancelled);
    }
    if let Some(t) = total {
        if out.len() as u64 != t {
            return Err(SourceAttemptError::Retryable(
                "谱面下载不完整，请重试".to_string(),
            ));
        }
    }
    on_progress(out.len() as u64, total, 0, source);
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
async fn run_idm_segmented_download(
    client: &ProxyAwareClientPool,
    source: BeatmapDownloadSource,
    direct_url: Url,
    etag: String,
    probe_bytes: Vec<u8>,
    probe_end: u64,
    total: u64,
    initial_workers: usize,
    abort_if_too_slow: bool,
    cancel: Arc<CancellationToken>,
    speed_tracker: Arc<Mutex<SpeedTracker>>,
    on_progress: Arc<dyn Fn(u64, Option<u64>, u64, BeatmapDownloadSource) + Send + Sync>,
) -> Result<Vec<u8>, SourceAttemptError> {
    let scheduler = Mutex::new(SegmentScheduler::new(probe_end, total, initial_workers));
    let total_loaded = AtomicU64::new(probe_bytes.len() as u64);
    let lock = || scheduler.lock().unwrap_or_else(|e| e.into_inner());

    // Poll the workers within this attempt, so dropping it also drops every request and timer.
    let worker = || async {
        loop {
            if cancel.is_cancelled() {
                return Err(SourceAttemptError::Cancelled);
            }
            let Some(seg) = lock().claim_work() else {
                return Ok(());
            };
            let start = seg.current.load(Ordering::Acquire);
            let request_end = seg.end.load(Ordering::Acquire);
            let request = client.send(|c| {
                let mut req = c
                    .get(direct_url.clone())
                    .header(reqwest::header::IF_RANGE, &etag)
                    .header(RANGE, format!("bytes={start}-{request_end}"))
                    .header(reqwest::header::ACCEPT_ENCODING, "identity");
                if matches!(source, BeatmapDownloadSource::CloudRelay) {
                    req = req.header("X-HSB-Client", "desktop");
                }
                req
            });
            let mut response = match tokio::time::timeout(BEATMAP_FIRST_BYTE_TIMEOUT, request).await
            {
                Ok(Ok(response)) => response,
                _ => {
                    lock().requeue_segment(seg.id, start, Vec::new(), false, "分片连接中断")?;
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    continue;
                }
            };

            let status = response.status();
            if matches!(
                status,
                StatusCode::OK
                    | StatusCode::PRECONDITION_FAILED
                    | StatusCode::RANGE_NOT_SATISFIABLE
                    | StatusCode::FORBIDDEN
                    | StatusCode::UNAUTHORIZED
            ) || status.is_redirection()
                || (status == StatusCode::PARTIAL_CONTENT
                    && strong_etag(response.headers()) != Some(etag.as_str()))
            {
                return Err(SourceAttemptError::RepresentationChanged);
            }
            let throttled = matches!(
                status,
                StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
            );
            let actual_range = response
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|value| value.to_str().ok())
                .and_then(parse_content_range);
            if status != StatusCode::PARTIAL_CONTENT
                || actual_range != Some((start, request_end, total))
            {
                drop(response);
                let reason = if throttled {
                    "下载源限流"
                } else {
                    "分片响应异常"
                };
                lock().requeue_segment(seg.id, start, Vec::new(), true, reason)?;
                if throttled {
                    tokio::time::sleep(Duration::from_millis(600)).await;
                }
                continue;
            }

            let mut data = Vec::new();
            let mut cursor = start;
            while cursor <= seg.end.load(Ordering::Acquire) {
                let chunk = match read_chunk_bounded(&mut response, &cancel).await {
                    Ok(Some(chunk)) => chunk,
                    Err(SourceAttemptError::Cancelled) => {
                        return Err(SourceAttemptError::Cancelled)
                    }
                    Ok(None) | Err(_) => break,
                };
                let remaining = (seg.end.load(Ordering::Acquire) + 1).saturating_sub(cursor);
                let take = chunk.len().min(remaining as usize);
                if take == 0 {
                    continue;
                }
                data.extend_from_slice(&chunk[..take]);
                cursor += take as u64;
                seg.current.store(cursor, Ordering::Release);
                let loaded = total_loaded.fetch_add(take as u64, Ordering::Relaxed) + take as u64;
                let (speed, slow) = speed_tracker
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .record_and_maybe_emit(loaded, false);
                if let Some(speed) = speed {
                    on_progress(loaded, Some(total), speed, source);
                }
                if abort_if_too_slow && slow {
                    return Err(SourceAttemptError::TooSlow);
                }
            }
            drop(response);
            if cursor > seg.end.load(Ordering::Acquire) {
                lock().finish_segment(seg.id, start, data);
            } else {
                lock().requeue_segment(seg.id, start, data, false, "分片传输中断")?;
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    };
    futures_util::future::try_join_all((0..initial_workers).map(|_| worker())).await?;
    if cancel.is_cancelled() {
        return Err(SourceAttemptError::Cancelled);
    }
    let sched = scheduler.into_inner().unwrap_or_else(|e| e.into_inner());
    let bytes = sched.assemble(probe_bytes, total)?;
    on_progress(total, Some(total), 0, source);
    Ok(bytes)
}

async fn read_chunk_bounded(
    res: &mut reqwest::Response,
    cancel: &Arc<CancellationToken>,
) -> Result<Option<Vec<u8>>, SourceAttemptError> {
    if cancel.is_cancelled() {
        return Err(SourceAttemptError::Cancelled);
    }
    let next = tokio::time::timeout(BEATMAP_FIRST_BYTE_TIMEOUT, res.chunk())
        .await
        .map_err(|_| SourceAttemptError::Retryable("下载流超时".to_string()))?
        .map_err(|_| SourceAttemptError::Retryable("下载流中断".to_string()))?;
    if cancel.is_cancelled() {
        return Err(SourceAttemptError::Cancelled);
    }
    Ok(next.map(|b| b.to_vec()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net_proxy::ProxyConfig;
    use reqwest::Client;
    use std::io::Write;

    fn test_pool(proxy: Option<String>) -> ProxyAwareClientPool {
        ProxyAwareClientPool::with_snapshot_provider(
            Arc::new(|b| b.redirect(reqwest::redirect::Policy::none())),
            Arc::new(move || ProxyConfig {
                all_proxy: proxy.clone(),
                ..Default::default()
            }),
        )
    }

    fn make_valid_zip(payload_size: usize) -> Vec<u8> {
        let buf = std::io::Cursor::new(Vec::new());
        let mut writer = zip::ZipWriter::new(buf);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        writer.start_file("map.osu", opts).unwrap();
        let data = vec![b'A'; payload_size];
        writer.write_all(&data).unwrap();
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn parse_beatmap_link_supports_set_and_difficulty_urls() {
        let a = parse_beatmap_link("https://osu.ppy.sh/beatmapsets/68864#osu/198431").unwrap();
        assert_eq!(a.set_id, Some(68864));
        assert_eq!(a.beatmap_id, Some(198431));
        assert_eq!(a.url, "https://osu.ppy.sh/beatmapsets/68864#osu/198431");

        let b = parse_beatmap_link("http://old.ppy.sh/s/68864").unwrap();
        assert_eq!(b.set_id, Some(68864));
        assert_eq!(b.beatmap_id, None);

        let c = parse_beatmap_link("https://osu.ppy.sh/b/198431").unwrap();
        assert_eq!(c.set_id, None);
        assert_eq!(c.beatmap_id, Some(198431));

        assert!(parse_beatmap_link("https://evil.test/beatmapsets/68864").is_err());
        assert!(parse_beatmap_link("https://osu.ppy.sh/beatmapsets/0").is_err());
    }

    #[test]
    fn source_plan_respects_mode() {
        assert_eq!(
            build_source_plan(BeatmapDownloadSourceMode::CloudRelayFirst),
            vec![
                BeatmapDownloadSource::CloudRelay,
                BeatmapDownloadSource::Sayobot,
                BeatmapDownloadSource::OsuDirect,
            ]
        );
        assert_eq!(
            build_source_plan(BeatmapDownloadSourceMode::Auto),
            vec![
                BeatmapDownloadSource::Sayobot,
                BeatmapDownloadSource::CloudRelay,
                BeatmapDownloadSource::OsuDirect,
            ]
        );
        assert_eq!(
            build_source_plan(BeatmapDownloadSourceMode::OsuDirectFirst),
            vec![
                BeatmapDownloadSource::OsuDirect,
                BeatmapDownloadSource::CloudRelay,
                BeatmapDownloadSource::Sayobot,
            ]
        );
    }

    #[test]
    fn trusted_url_validation_matches_each_source() {
        assert!(is_trusted_source_url(
            BeatmapDownloadSource::CloudRelay,
            &Url::parse("https://live.hitsoundbox.com/api/mirror/beatmapsets/68864").unwrap(),
            68864
        ));
        assert!(!is_trusted_source_url(
            BeatmapDownloadSource::CloudRelay,
            &Url::parse("https://live.hitsoundbox.com/api/mirror/beatmapsets/688641").unwrap(),
            68864
        ));
        assert!(!is_trusted_source_url(
            BeatmapDownloadSource::CloudRelay,
            &Url::parse("https://evil.example/api/mirror/beatmapsets/68864").unwrap(),
            68864
        ));
        assert!(is_trusted_source_url(
            BeatmapDownloadSource::Sayobot,
            &Url::parse("https://cmcc.sayobot.cn:25225/beatmaps/6/8864/novideo").unwrap(),
            68864
        ));
        assert!(!is_trusted_source_url(
            BeatmapDownloadSource::Sayobot,
            &Url::parse("https://cmcc.sayobot.cn:25225/beatmaps/6/8864/full").unwrap(),
            68864
        ));
        assert!(is_trusted_source_url(
            BeatmapDownloadSource::OsuDirect,
            &Url::parse("https://storage.osu.direct/osudirect/osz/68864%20Artist.osz").unwrap(),
            68864
        ));
        assert!(!is_trusted_source_url(
            BeatmapDownloadSource::OsuDirect,
            &Url::parse("https://storage.osu.direct/osudirect/osz/688641%20Other.osz").unwrap(),
            68864
        ));
    }

    #[test]
    fn trusted_oszn_url_requires_matching_set_and_exact_directory() {
        let trusted = |path: &str| {
            let url = Url::parse(&format!("https://storage.osu.direct/osudirect/{path}")).unwrap();
            is_trusted_source_url(BeatmapDownloadSource::OsuDirect, &url, 68864)
        };
        assert!(trusted(
            "oszn/68864%20Artist%20-%20Title%20%5Bno%20video%5D.osz"
        ));
        assert!(!trusted("oszn/688641%20Other.osz"));
        assert!(!trusted("osz2/68864%20Artist.osz"));
        assert!(!trusted("osznn/68864%20Artist.osz"));
    }

    #[test]
    fn dynamic_in_half_split_divides_largest_active_segment() {
        let total = 4 * 1024 * 1024;
        let probe_end = PROBE_RANGE_BYTES - 1;
        let mut sched = SegmentScheduler::new(probe_end, total, 4);
        let s1 = sched.claim_work().unwrap();
        let s2 = sched.claim_work().unwrap();
        let s3 = sched.claim_work().unwrap();
        let s4 = sched.claim_work().unwrap();

        let s1_end = s1.end.load(Ordering::Acquire);
        let s1_len = (s1_end - s1.start + 1) as usize;
        sched.finish_segment(s1.id, s1.start, vec![1u8; s1_len]);

        let split = sched
            .claim_work()
            .expect("should split remaining large active segment");
        assert!(split.start > s2.start);
        assert!(split.end.load(Ordering::Acquire) >= split.start);
        drop((s3, s4));
    }

    #[test]
    fn retry_after_split_keeps_only_the_remaining_owned_bytes() {
        let total = MIN_SPLIT_REMAINING_BYTES + 64;
        let mut scheduler = SegmentScheduler::new(0, total, 2);
        let first = scheduler.claim_work().unwrap();
        let old_end = first.end.load(Ordering::Acquire);
        let tail = scheduler.claim_work().unwrap();
        assert!(first.end.load(Ordering::Acquire) < old_end);
        scheduler
            .requeue_segment(first.id, 1, vec![2, 3], false, "retry")
            .unwrap();
        assert_eq!(scheduler.active_workers, 1);
        let retry = scheduler.claim_work().unwrap();
        assert_eq!(retry.start, 3);
        assert_eq!(retry.end.load(Ordering::Acquire) + 1, tail.start);
        scheduler.finish_segment(
            retry.id,
            retry.start,
            vec![4; (tail.start - retry.start) as usize],
        );
        scheduler.finish_segment(tail.id, tail.start, vec![5; (total - tail.start) as usize]);
        assert_eq!(scheduler.active_workers, 0);
        let bytes = scheduler.assemble(vec![1], total).unwrap();
        assert_eq!(&bytes[..4], &[1, 2, 3, 4]);
        assert_eq!(bytes[tail.start as usize], 5);
    }

    #[tokio::test]
    async fn metadata_scan_caps_chunked_bodies_before_eof() {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/metadata", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 2048];
            assert!(socket.read(&mut request).await.unwrap() > 0);
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
                .await
                .unwrap();
            let chunk = vec![b' '; 32768];
            for _ in 0..(MAX_MIRROR_METADATA_BYTES / chunk.len()) {
                socket.write_all(b"8000\r\n").await.unwrap();
                socket.write_all(&chunk).await.unwrap();
                socket.write_all(b"\r\n").await.unwrap();
            }
            socket.write_all(b"1\r\nx\r\n").await.unwrap();
            // Never send the terminating chunk. The client must stop as soon as it exceeds the budget.
            std::future::pending::<()>().await;
        });
        let res = Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(url)
            .send()
            .await
            .unwrap();
        assert!(res.content_length().is_none());
        let value = tokio::time::timeout(
            Duration::from_secs(3),
            read_mirror_metadata(res, &CancellationToken::new()),
        )
        .await
        .expect("did not stop after the first excess byte");
        assert!(value.is_none());
        server.abort();
        let mut exact = Vec::from(&b"{}"[..]);
        exact.resize(MAX_MIRROR_METADATA_BYTES, b' ');
        let res = reqwest::Response::from(http::Response::new(exact));
        assert_eq!(
            read_mirror_metadata(res, &CancellationToken::new()).await,
            Some(serde_json::json!({}))
        );
    }

    #[tokio::test]
    async fn unversioned_or_changed_mirror_restarts_from_zero_with_one_full_response() {
        use axum::{routing::get, Router};
        use std::sync::atomic::AtomicUsize;
        for tag in [None, Some("W/\"old\""), Some("\"old\"")] {
            let bytes = make_valid_zip(1024);
            let expected = bytes.clone();
            let full = Arc::new(AtomicUsize::new(0));
            let range = Arc::new(AtomicUsize::new(0));
            let (fc, rc) = (full.clone(), range.clone());
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = Url::parse(&format!(
                "http://{}/archive",
                listener.local_addr().unwrap()
            ))
            .unwrap();
            let app = Router::new().route(
                "/archive",
                get(move |headers: axum::http::HeaderMap| {
                    let (bytes, fc, rc) = (bytes.clone(), fc.clone(), rc.clone());
                    async move {
                        let mut res = axum::http::Response::builder();
                        let body = match headers.get("range").and_then(|h| h.to_str().ok()) {
                            Some("bytes=0-63") => {
                                res = res
                                    .status(206)
                                    .header("content-range", format!("bytes 0-63/{}", bytes.len()));
                                if let Some(t) = tag {
                                    res = res.header("etag", t);
                                }
                                let mut old = bytes[..64].to_vec();
                                old[45] ^= 1;
                                old
                            }
                            Some(_) => {
                                rc.fetch_add(1, Ordering::SeqCst);
                                assert_eq!(headers["if-range"], "\"old\"");
                                res = res.status(206).header("etag", "\"new\"").header(
                                    "content-range",
                                    format!("bytes 64-{}/{}", bytes.len() - 1, bytes.len()),
                                );
                                bytes[64..].to_vec()
                            }
                            None => {
                                fc.fetch_add(1, Ordering::SeqCst);
                                bytes
                            }
                        };
                        res.body(axum::body::Body::from(body)).unwrap()
                    }
                }),
            );
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let client = Client::builder().no_proxy().build().unwrap();
            let probe = client
                .get(url.clone())
                .header("Range", "bytes=0-63")
                .send()
                .await
                .unwrap();
            let retry = async {
                // Waiting for full-response headers must not consume its transfer grace period.
                if tag.is_none() {
                    tokio::time::sleep(SLOW_GRACE_PERIOD).await;
                }
                Ok((client.get(url.clone()).send().await.unwrap(), url.clone()))
            };
            let result = finish_source_download(
                &test_pool(None),
                BeatmapDownloadSource::OsuDirect,
                (probe, url.clone()),
                retry,
                true,
                Arc::new(CancellationToken::new()),
                Arc::new(|_, _, _, _| {}),
            )
            .await
            .unwrap();
            assert_eq!(result, expected);
            assert_eq!(full.load(Ordering::SeqCst), 1);
            assert_eq!(
                range.load(Ordering::SeqCst),
                usize::from(tag == Some("\"old\""))
            );
            server.abort();
        }
    }

    #[tokio::test]
    async fn segmented_workers_reuse_the_probes_direct_fallback() {
        use axum::{body::Body, routing::get, Router};
        use std::sync::atomic::AtomicUsize;
        use tokio::net::TcpListener;

        const TOTAL: u64 = MIN_SPLIT_REMAINING_BYTES * 4 + 1;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let url = Url::parse(&format!("http://archive.test:{}/archive", addr.port())).unwrap();
        let ranges = Arc::new(AtomicUsize::new(0));
        let counted = ranges.clone();
        let upstream = Router::new().route(
            "/archive",
            get(move |headers: http::HeaderMap| {
                counted.fetch_add(1, Ordering::SeqCst);
                async move {
                    let (start, end) = headers["range"]
                        .to_str()
                        .unwrap()
                        .strip_prefix("bytes=")
                        .unwrap()
                        .split_once('-')
                        .unwrap();
                    let (start, end) = (start.parse::<u64>().unwrap(), end.parse::<u64>().unwrap());
                    if start > 0 {
                        assert_eq!(headers["if-range"], "\"v1\"");
                    }
                    http::Response::builder()
                        .status(206)
                        .header("etag", "\"v1\"")
                        .header("content-range", format!("bytes {start}-{end}/{TOTAL}"))
                        .body(Body::from(vec![7; (end - start + 1) as usize]))
                        .unwrap()
                }
            }),
        );
        let serving = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
        let dead_proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_addr = dead_proxy.local_addr().unwrap();
        drop(dead_proxy);
        let endpoint = format!("socks5h://{dead_addr}");
        let task = ProxyAwareClientPool::with_snapshot_provider(
            Arc::new(move |b| b.resolve("archive.test", addr)),
            Arc::new(move || ProxyConfig {
                all_proxy: Some(endpoint.clone()),
                ..Default::default()
            }),
        )
        .new_task_scope();
        let probe = task
            .send(|c| c.get(url.clone()).header("range", "bytes=0-0"))
            .await
            .unwrap();
        let bytes = run_idm_segmented_download(
            &task,
            BeatmapDownloadSource::OsuDirect,
            url,
            "\"v1\"".into(),
            probe.bytes().await.unwrap().to_vec(),
            0,
            TOTAL,
            4,
            false,
            Arc::new(CancellationToken::new()),
            Arc::new(Mutex::new(SpeedTracker::new())),
            Arc::new(|_, _, _, _| {}),
        )
        .await
        .unwrap();
        assert_eq!(bytes, vec![7; TOTAL as usize]);
        assert!(ranges.load(Ordering::SeqCst) >= 5);
        serving.abort();
    }

    #[tokio::test]
    async fn range_responses_are_bound_to_the_probed_representation() {
        use axum::{routing::get, Router};
        for (response_etag, success) in [
            ("\"first\"", true),
            ("\"other\"", false),
            ("W/\"first\"", false),
            ("", false),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = Url::parse(&format!(
                "http://{}/archive",
                listener.local_addr().unwrap()
            ))
            .unwrap();
            let app = Router::new().route(
                "/archive",
                get(move |headers: axum::http::HeaderMap| async move {
                    assert_eq!(headers["if-range"], "\"first\"");
                    let mut response = axum::http::Response::builder()
                        .status(206)
                        .header("content-range", "bytes 1-3/4");
                    if !response_etag.is_empty() {
                        response = response.header("etag", response_etag);
                    }
                    response.body(axum::body::Body::from("bcd")).unwrap()
                }),
            );
            let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let result = run_idm_segmented_download(
                &test_pool(None),
                BeatmapDownloadSource::OsuDirect,
                url,
                "\"first\"".into(),
                vec![b'a'],
                0,
                4,
                1,
                false,
                Arc::new(CancellationToken::new()),
                Arc::new(Mutex::new(SpeedTracker::new())),
                Arc::new(|_, _, _, _| {}),
            )
            .await;
            if success {
                assert_eq!(result.unwrap(), b"abcd");
            } else {
                assert!(matches!(
                    result,
                    Err(SourceAttemptError::RepresentationChanged)
                ));
            }
            server.abort();
        }
    }

    #[tokio::test]
    async fn dropping_an_attempt_releases_its_pending_range_request() {
        use tokio::io::AsyncReadExt as _;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/archive",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let client = test_pool(None);
        let mut work = Box::pin(run_idm_segmented_download(
            &client,
            BeatmapDownloadSource::OsuDirect,
            url,
            "\"stable\"".into(),
            vec![0],
            0,
            128,
            1,
            false,
            Arc::new(CancellationToken::new()),
            Arc::new(Mutex::new(SpeedTracker::new())),
            Arc::new(|_, _, _, _| {}),
        ));
        let (mut socket, _) = tokio::select! {
            socket = listener.accept() => socket.unwrap(),
            _ = &mut work => panic!("attempt finished before opening a connection"),
            _ = tokio::time::sleep(Duration::from_secs(3)) => panic!("connection timed out"),
        };
        drop(work);
        let mut request = Vec::new();
        let result =
            tokio::time::timeout(Duration::from_secs(2), socket.read_to_end(&mut request)).await;
        assert!(
            result.is_ok(),
            "request stayed connected after its parent attempt was dropped"
        );
    }

    #[tokio::test]
    async fn cancelling_the_registered_download_closes_a_stalled_connection() {
        use tokio::io::AsyncReadExt as _;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        let client = test_pool(Some(proxy));
        let manager = BeatmapDownloadManager::new();
        let cancel = manager.register("stalled");
        let mut work = Box::pin(download_beatmap_archive(
            &client,
            "https://osu.ppy.sh/s/39804",
            BeatmapDownloadSourceMode::OsuDirectFirst,
            cancel.clone(),
            |_, _, _, _| {},
        ));
        let (mut socket, _) = tokio::select! {
            accepted = listener.accept() => accepted.unwrap(),
            res = &mut work => panic!("download finished before connecting: {:?}", res.err()),
            _ = tokio::time::sleep(Duration::from_secs(3)) => panic!("no proxy connection"),
        };
        let mut buf = [0; 512];
        let n = tokio::select! {
            read = socket.read(&mut buf) => read.unwrap(),
            _ = &mut work => panic!("download finished before asking for a tunnel"),
        };
        assert!(std::str::from_utf8(&buf[..n])
            .unwrap()
            .starts_with("CONNECT "));
        manager.cancel("stalled");
        let error = tokio::time::timeout(Duration::from_millis(750), work)
            .await
            .expect("cancellation waited for the upstream timeout")
            .err()
            .unwrap();
        assert_eq!(error, "已取消调取");
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(2), socket.read_to_end(&mut rest))
            .await
            .unwrap()
            .unwrap();
        manager.unregister("stalled", &cancel);
    }

    #[tokio::test]
    #[ignore = "real loopback transfer lasting over 90 seconds"]
    async fn native_archive_continues_while_a_slow_source_is_delivering_bytes() {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
        let expected = make_valid_zip(4 * 1024 * 1024);
        let body = expected.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/archive",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let started = Instant::now();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 1024];
            assert!(socket.read(&mut request).await.unwrap() > 0);
            socket
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            // Keep the average above 32 KiB/s even at the first partial read of each burst.
            for chunk in body.chunks(body.len().div_ceil(200)) {
                tokio::time::sleep(Duration::from_millis(500)).await;
                socket.write_all(chunk).await.unwrap();
            }
        });
        let client = Client::builder().no_proxy().build().unwrap();
        let cancel = Arc::new(CancellationToken::new());
        let response = client.get(url.clone()).send().await.unwrap();
        let pool = test_pool(None);
        let result = download_until_idle(&cancel, Arc::new(|_, _, _, _| {}), |progress| {
            finish_source_download(
                &pool,
                BeatmapDownloadSource::Sayobot,
                (response, url),
                std::future::pending(),
                true,
                cancel.clone(),
                progress,
            )
        })
        .await
        .unwrap();
        server.await.unwrap();
        assert_eq!(result, expected);
        assert!(started.elapsed() > BEATMAP_DOWNLOAD_TIMEOUT);
    }

    #[test]
    fn zip_validation_accepts_valid_and_rejects_corrupt() {
        let valid = make_valid_zip(4096);
        assert!(validate_zip_bytes(&valid).is_ok());
        assert!(validate_zip_bytes(b"<html>login</html>").is_err());
        assert!(validate_zip_bytes(&valid[..16]).is_err());
    }

    #[test]
    fn parse_content_range_validates_bounds() {
        assert_eq!(
            parse_content_range("bytes 0-1023/6487892"),
            Some((0, 1023, 6487892))
        );
        assert_eq!(parse_content_range("bytes 10-5/100"), None);
        assert_eq!(parse_content_range("bytes 0-100/100"), None);
    }
}
