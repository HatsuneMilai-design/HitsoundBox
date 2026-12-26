use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, LazyLock};
use std::thread;
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;
use serde::{Deserialize, Serialize};
use tempfile::{Builder, TempPath};

const MAX_WAV: usize = 128 * 1024 * 1024;
const MAX_DIAGNOSTICS: usize = 64 * 1024;
const MAX_STDOUT_LINE: usize = 64 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalTimingAnlyzResult {
    pub bpm: f64,
    pub offset_ms: f64,
    pub exe_path: String,
    pub warnings: Vec<String>,
    pub raw_diagnostics: String,
}

pub(crate) fn local_path_syntax(path: &Path) -> bool {
    path.is_absolute()
        && !crate::commands::is_unc_or_device_path(path)
        && !path.components().any(|c| match c {
            Component::ParentDir => true,
            Component::Normal(s) => s.to_string_lossy().contains(':'),
            _ => false,
        })
}

pub(crate) fn canonical_local(path: &Path) -> Result<PathBuf, String> {
    if !local_path_syntax(path) {
        return Err("请选择本地绝对路径，不支持 UNC、设备路径或父目录跳转".into());
    }
    let resolved = fs::canonicalize(path).map_err(|e| format!("无法解析本地路径：{e}"))?;
    // Windows canonicalize adds a verbatim prefix even for ordinary local drive files.
    #[cfg(windows)]
    {
        use std::path::Prefix;
        if !matches!(resolved.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::VerbatimDisk(_) | Prefix::Disk(_)))
        {
            return Err("路径目标不是本地磁盘文件".into());
        }
        let text = resolved.to_str().ok_or("无效的本地路径")?;
        Ok(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(text)))
    }
    #[cfg(not(windows))]
    Ok(resolved)
}

fn is_exe(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
}

pub(crate) fn validated_exe(path: &Path) -> Result<PathBuf, String> {
    if !is_exe(path) {
        return Err("请选择 .exe 可执行文件".into());
    }
    let resolved = canonical_local(path)?;
    if !resolved.is_file() || !is_exe(&resolved) {
        return Err("分析器必须是已存在的本地 .exe 文件".into());
    }
    Ok(resolved)
}

pub fn detect_timing_analyzer_exe(songs_folder: &str) -> Option<String> {
    let songs = canonical_local(Path::new(songs_folder.trim())).ok()?;
    if !songs.is_dir() {
        return None;
    }
    for dir in songs.parent().into_iter().chain(Some(songs.as_path())) {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        let best = entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().to_str()?.to_ascii_lowercase();
                if !name.starts_with("timinganlyz")
                    || !name.ends_with(".exe")
                    || !entry.file_type().ok()?.is_file()
                {
                    return None;
                }
                let resolved = validated_exe(&entry.path()).ok()?;
                (resolved.parent() == Some(dir)).then_some((name, resolved))
            })
            .max();
        if let Some((_, path)) = best {
            return path.to_str().map(str::to_owned);
        }
    }
    None
}

fn read_first_pair(mut reader: impl BufRead) -> Result<(f64, f64), String> {
    static FIELD: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\b(bpm|offset):[ \t]*(\S*)[ \t]*$").unwrap());
    let mut bpm = None;
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = (&mut reader)
            .take(MAX_STDOUT_LINE as u64 + 1)
            .read_until(b'\n', &mut line)
            .map_err(|e| format!("读取分析器输出失败：{e}"))?;
        if n == 0 {
            return Err("分析器未返回完整的 BPM 和 Offset".into());
        }
        if n > MAX_STDOUT_LINE {
            return Err("分析器输出行过长".into());
        }
        let text = String::from_utf8_lossy(&line);
        if text
            .trim_start()
            .get(..9)
            .is_some_and(|s| s.eq_ignore_ascii_case("Input BPM"))
        {
            bpm = None;
        }
        let Some(fields) = FIELD.captures(text.trim_end()) else {
            continue;
        };
        let value = fields[2].parse::<f64>().ok().filter(|v| v.is_finite());
        if fields[1].eq_ignore_ascii_case("bpm") {
            bpm = value.filter(|v| *v > 0.0);
        } else if let (Some(b), Some(offset)) = (bpm.take(), value) {
            return Ok((b, offset));
        }
    }
}

fn diagnostics(stderr: &str) -> &str {
    static ROUND: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)Calculating BPM\.\.\.").unwrap());
    let mut rounds = ROUND.find_iter(stderr);
    let Some(first) = rounds.next() else {
        return stderr.trim();
    };
    // With known BPM the first round skips "Calculating BPM..." entirely.
    let end = if stderr[..first.start()]
        .to_ascii_lowercase()
        .contains("calculating offset...")
    {
        first.start()
    } else {
        rounds.next().map_or(stderr.len(), |m| m.start())
    };
    stderr[..end].trim()
}

fn result(pair: (f64, f64), stderr: &str, exe_path: &str) -> ExternalTimingAnlyzResult {
    let raw = diagnostics(stderr);
    ExternalTimingAnlyzResult {
        bpm: pair.0,
        offset_ms: pair.1,
        exe_path: exe_path.into(),
        warnings: raw
            .lines()
            .map(str::trim)
            .filter(|line| {
                line.get(..5)
                    .is_some_and(|s| s.eq_ignore_ascii_case("INFO:"))
            })
            .map(str::to_owned)
            .collect(),
        raw_diagnostics: raw.into(),
    }
}

pub fn parse_timing_anlyz_output(
    stdout: &str,
    stderr: &str,
    exe_path: &str,
) -> Result<ExternalTimingAnlyzResult, String> {
    Ok(result(
        read_first_pair(stdout.as_bytes())?,
        stderr,
        exe_path,
    ))
}

fn temp_wav(encoded: &str, limit: usize) -> Result<TempPath, String> {
    if encoded.len() > limit.div_ceil(3) * 4 {
        return Err("WAV 数据超过大小限制".into());
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|e| format!("无效的 WAV base64：{e}"))?;
    if bytes.len() > limit {
        return Err("WAV 数据超过大小限制".into());
    }
    let mut file = Builder::new()
        .prefix("hsb-timing-")
        .suffix(".wav")
        .tempfile()
        .map_err(|e| format!("创建临时 WAV 失败：{e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("写入临时 WAV 失败：{e}"))?;
    Ok(file.into_temp_path())
}

fn read_diagnostics(mut pipe: impl Read) -> std::io::Result<Vec<u8>> {
    // Keep draining after the retention limit so a noisy stderr cannot block stdout.
    let mut retained = Vec::new();
    let mut buf = [0; 8192];
    loop {
        let n = pipe.read(&mut buf)?;
        if n == 0 {
            return Ok(retained);
        }
        let keep = n.min(MAX_DIAGNOSTICS - retained.len());
        retained.extend_from_slice(&buf[..keep]);
    }
}

fn analyze_command(
    mut command: Command,
    exe_path: &str,
    known_bpm: Option<f64>,
    timeout: Duration,
) -> Result<ExternalTimingAnlyzResult, String> {
    if known_bpm.is_some_and(|b| !b.is_finite() || b <= 0.0) {
        return Err("已知 BPM 必须是有限正数".into());
    }
    let input = known_bpm.map_or_else(|| "\r\n".into(), |b| format!("{b:.3}\r\n"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let deadline = Instant::now() + timeout;
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动分析器失败：{e}"))?;
    let (tx, rx) = mpsc::channel();
    let (err_tx, err_rx) = mpsc::channel();
    let run = (|| {
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法获取分析器标准输出管道".to_owned())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "无法获取分析器标准错误管道".to_owned())?;
        thread::Builder::new()
            .spawn(move || {
                let _ = tx.send(read_first_pair(BufReader::new(stdout)));
            })
            .map_err(|e| e.to_string())?;
        thread::Builder::new()
            .spawn(move || {
                let _ = err_tx.send(read_diagnostics(stderr));
            })
            .map_err(|e| e.to_string())?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法获取分析器标准输入管道".to_owned())?;
        stdin
            .write_all(input.as_bytes())
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("写入分析器输入失败：{e}"))?;
        drop(stdin);
        rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|e| match e {
                mpsc::RecvTimeoutError::Timeout => "分析器运行超时".to_owned(),
                mpsc::RecvTimeoutError::Disconnected => "分析器输出线程已关闭".to_owned(),
            })?
    })();
    // All paths after spawn converge here, including broken stdin and reader errors.
    let _ = child.kill();
    let status = child.wait().map_err(|e| format!("回收分析器失败：{e}"))?;
    let bytes = err_rx
        .recv_timeout(Duration::from_millis(250))
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    let stderr = String::from_utf8_lossy(&bytes);
    run.map(|pair| result(pair, &stderr, exe_path))
        .map_err(|e| format!("{e}（{status}） {}", diagnostics(&stderr)))
}

fn with_audio_path<T>(
    audio_path: Option<&Path>,
    wav_bytes_base64: Option<&str>,
    analyze: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    if let Some(audio) = audio_path
        .and_then(|p| canonical_local(p).ok())
        .filter(|p| p.is_file())
    {
        return analyze(&audio);
    }
    let temporary = temp_wav(wav_bytes_base64.ok_or("缺少本地音频或 WAV 数据")?, MAX_WAV)?;
    analyze(&temporary)
}

pub fn run_timing_anlyz(
    exe_path: &Path,
    audio_path: Option<&Path>,
    wav_bytes_base64: Option<&str>,
    known_bpm: Option<f64>,
) -> Result<ExternalTimingAnlyzResult, String> {
    let exe = validated_exe(exe_path)?;
    with_audio_path(audio_path, wav_bytes_base64, |audio| {
        let mut command = Command::new(&exe);
        command.arg(audio);
        analyze_command(
            command,
            exe.to_str().ok_or("无效的分析器路径")?,
            known_bpm,
            Duration::from_secs(15),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, Cursor};

    #[test]
    fn parses_first_complete_round_and_truncates_diagnostics() {
        let out = "Offset: 7\r\nBPM: junk\r\nOffset: 3\r\nInput BPM (Empty for auto detection): bPm: 140.125\r\nOffSET: -178.25\r\nBPM: 200\r\nOffset: 10\r\n";
        let err = "Calculating BPM...\r\nINFO: first\r\nCalculating BPM...\r\nINFO: second";
        let result = parse_timing_anlyz_output(out, err, "tool.exe").unwrap();
        assert_eq!((result.bpm, result.offset_ms), (140.125, -178.25));
        assert!(result.warnings.iter().any(|w| w.contains("first")));
        assert!(!result.raw_diagnostics.contains("second"));
        assert_eq!(result.exe_path, "tool.exe");
        for invalid in [
            "BPM: 140\nOffset:",
            "BPM: NaN\nOffset: 0",
            "BPM: 140\nOffset: inf",
            "BPM: 0\nOffset: 7",
        ] {
            assert!(parse_timing_anlyz_output(invalid, "", "").is_err());
        }
        let partial =
            "BPM: 90\nInput BPM (Empty for auto detection):\nOffset: 15\nBPM: 142\nOffset: 18";
        let parsed = parse_timing_anlyz_output(partial, "", "").unwrap();
        assert_eq!((parsed.bpm, parsed.offset_ms), (142.0, 18.0));
    }

    #[test]
    fn detects_regular_exes_parent_first_then_songs() {
        let root = tempfile::tempdir().unwrap();
        let songs = root.path().join("Songs");
        fs::create_dir(&songs).unwrap();
        fs::create_dir(root.path().join("TimingAnlyz9.exe")).unwrap();
        let in_songs = songs.join("TimingAnlyz9.exe");
        let first = root.path().join("TimingAnlyz 0.32.4.EXE");
        let older = root.path().join("TimingAnlyz 0.31.exe");
        for p in [
            &first,
            &older,
            &in_songs,
            &root.path().join("TimingAnlyz99.exe.txt"),
        ] {
            fs::write(p, []).unwrap();
        }
        let detect = || PathBuf::from(detect_timing_analyzer_exe(songs.to_str().unwrap()).unwrap());
        assert_eq!(detect(), first);
        fs::remove_file(first).unwrap();
        fs::remove_file(older).unwrap();
        assert_eq!(detect(), in_songs);
    }

    #[test]
    fn rejects_nonlocal_missing_and_non_executable_paths() {
        for path in [
            "",
            r"\\host\share\TimingAnlyz.exe",
            "//host/share/x.exe",
            r"\\?\C:\x.exe",
            r"\\.\C:\x.exe",
            "relative.exe",
        ] {
            assert!(validated_exe(Path::new(path)).is_err());
            assert!(detect_timing_analyzer_exe(path).is_none());
        }
        let root = tempfile::tempdir().unwrap();
        let fake = root.path().join("tool.exe");
        assert!(validated_exe(&fake).is_err());
        fs::create_dir(&fake).unwrap();
        assert!(validated_exe(&fake).is_err());
        let text = root.path().join("tool.txt");
        fs::write(&text, []).unwrap();
        assert!(validated_exe(&text).is_err());
    }

    #[test]
    fn temp_wav_is_unique_bounded_and_removed_on_drop() {
        let a = temp_wav("UklGRg==", 4).unwrap();
        let b = temp_wav("UklGRg==", 4).unwrap();
        let path = a.to_path_buf();
        assert_eq!(path.extension().unwrap(), "wav");
        assert_ne!(path, b.to_path_buf());
        assert_eq!(fs::read(&path).unwrap(), b"RIFF");
        drop(a);
        assert!(!path.exists());
        assert!(temp_wav("UklGRg==", 3).is_err());
        assert!(temp_wav("%%%%", 4).is_err());
        assert!(temp_wav("QUJD", 2).is_err());
    }

    #[test]
    fn fragmented_stdout_needs_the_complete_offset_line() {
        let output = b"Input BPM (Empty for auto detection): BPM: 140.00\r\nOffset: -178.25\r\nBPM: 99\r\nOffset: 0\r\n";
        for capacity in 1..=output.len() {
            let input = io::BufReader::with_capacity(capacity, Cursor::new(output));
            assert_eq!(read_first_pair(input).unwrap(), (140.0, -178.25));
        }
    }

    #[test]
    fn oversized_unterminated_line_cannot_become_a_partial_result() {
        let out = format!("BPM: 140\nOffset:{}1.25", " ".repeat(MAX_STDOUT_LINE));
        assert!(parse_timing_anlyz_output(&out, "", "").is_err());
    }

    #[test]
    fn known_bpm_diagnostics_end_when_auto_detection_restarts() {
        let err = "Calculating offset...\nINFO: first\nCalculating BPM...\nINFO: next\nCalculating BPM...";
        let parsed = parse_timing_anlyz_output("BPM: 140\nOffset: 178", err, "").unwrap();
        assert_eq!(parsed.warnings, ["INFO: first"]);
        assert!(!parsed.raw_diagnostics.contains("next"));
    }

    // Spawn the test binary as a pipe-driven analyzer so the lifecycle tests work on CI.
    #[test]
    fn fixture_process() {
        let Ok(mode) = std::env::var("HSB_TIMING_TEST_MODE") else {
            return;
        };
        let mut input = String::new();
        io::stdin().read_to_string(&mut input).unwrap();
        let lock = fs::File::create_new(std::env::var_os("HSB_TIMING_TEST_LOCK").unwrap()).unwrap();
        lock.lock().unwrap();
        assert_eq!(
            input,
            if mode == "known" {
                "140.125\r\n"
            } else {
                "\r\n"
            }
        );
        eprintln!("Calculating BPM...\nINFO: first\nCalculating BPM...\nINFO: second");
        // Exceed common pipe capacities before producing any stdout.
        io::stderr()
            .write_all(&vec![b' '; MAX_DIAGNOSTICS * 2])
            .unwrap();
        if mode == "error" {
            std::process::exit(23);
        }
        if mode != "timeout" {
            print!("BPM: 140.125\r\nOffset: 1");
            io::stdout().flush().unwrap();
            thread::sleep(Duration::from_millis(40));
            print!("78.25\r\nBPM: 70\r\nOffset: 0\r\n");
            io::stdout().flush().unwrap();
        }
        thread::sleep(Duration::from_secs(30));
    }

    fn fixture(mode: &str, timeout: Duration) -> Result<ExternalTimingAnlyzResult, String> {
        let dir = tempfile::tempdir().unwrap();
        let lock = dir.path().join("child.lock");
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "timing_anlyz::tests::fixture_process",
                "--nocapture",
            ])
            .env("HSB_TIMING_TEST_MODE", mode)
            .env("HSB_TIMING_TEST_LOCK", &lock);
        let result = analyze_command(
            command,
            "fixture.exe",
            (mode == "known").then_some(140.125),
            timeout,
        );
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(lock)
            .unwrap()
            .try_lock()
            .unwrap();
        result
    }

    #[test]
    fn closes_stdin_and_stops_loop_on_first_result() {
        for mode in ["known", "auto"] {
            let result = fixture(mode, Duration::from_secs(5)).unwrap();
            assert_eq!((result.bpm, result.offset_ms), (140.125, 178.25));
            assert!(!result.raw_diagnostics.contains("second"));
            assert!(result.raw_diagnostics.contains("first"));
        }
    }

    #[test]
    fn reports_timeout_and_exit_without_a_result() {
        let start = Instant::now();
        assert!(fixture("timeout", Duration::from_secs(2))
            .unwrap_err()
            .contains("超时"));
        assert!(start.elapsed() < Duration::from_secs(5));
        assert!(fixture("error", Duration::from_secs(5))
            .unwrap_err()
            .contains("23"));
    }

    #[test]
    fn fallback_wav_lives_through_analysis_and_is_removed_on_every_return() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing.wav");
        for mode in ["auto", "error", "timeout", "spawn-error"] {
            let mut observed = PathBuf::new();
            let analyzed = with_audio_path(Some(&missing), Some("UklGRg=="), |path| {
                observed = path.to_owned();
                assert_eq!(fs::read(path).unwrap(), b"RIFF");
                if mode == "spawn-error" {
                    return analyze_command(
                        Command::new(&missing),
                        "",
                        None,
                        Duration::from_secs(2),
                    );
                }
                fixture(mode, Duration::from_secs(2))
            });
            assert_eq!(analyzed.is_ok(), mode == "auto");
            assert!(!observed.exists());
        }
        fs::write(&missing, b"original").unwrap();
        with_audio_path(Some(&missing), Some("invalid"), |path| {
            assert_eq!(path, canonical_local(&missing).unwrap());
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read(missing).unwrap(), b"original");
    }

    #[test]
    fn real_analyzer_auto_and_known_bpm_when_configured() {
        let Some(exe) = std::env::var_os("HSB_TEST_TIMING_EXE") else {
            return;
        };
        let Some(audio) = std::env::var_os("HSB_TEST_TIMING_AUDIO_140") else {
            return;
        };
        let (exe, audio) = (Path::new(&exe), Path::new(&audio));
        if !exe.is_file() || !audio.is_file() {
            return;
        }
        for known in [None, Some(140.0)] {
            let result = run_timing_anlyz(exe, Some(audio), None, known).unwrap();
            println!(
                "TimingAnlyz known={known:?}: bpm={}, offset={} ms",
                result.bpm, result.offset_ms
            );
            assert!((result.bpm - 140.0).abs() < 0.01);
            assert!(result.offset_ms.is_finite());
        }
    }
}
