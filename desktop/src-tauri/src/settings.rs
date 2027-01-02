use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};

static SETTINGS_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DisplayMode {
    #[default]
    Windowed,
    Maximized,
    BorderlessFullscreen,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BeatmapDownloadSourceMode {
    #[default]
    #[serde(
        alias = "officialOnly",
        alias = "mirrorFirst",
        alias = "minoFirst",
        alias = "nekohaFirst",
        alias = "beatconnectFirst"
    )]
    Auto,
    CloudRelayFirst,
    OsuDirectFirst,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientSettings {
    #[serde(default)]
    pub display_mode: DisplayMode,
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default = "default_true")]
    pub custom_cursor: bool,
    #[serde(default = "default_true")]
    pub sidebar_animations: bool,
    #[serde(default = "default_true")]
    pub library_covers: bool,
    #[serde(default = "default_site_volume")]
    pub site_volume: u8,
    #[serde(default)]
    pub local_songs_folder: String,
    #[serde(default)]
    pub local_skins_folder: String,
    #[serde(default)]
    pub local_saved_songs_folder: String,
    #[serde(default)]
    pub timing_analyzer_exe_path: String,
    #[serde(default)]
    pub beatmap_download_source_mode: BeatmapDownloadSourceMode,
    #[serde(default)]
    pub update_notifications: bool,
    #[serde(default)]
    pub show_fps: bool,
    #[serde(default)]
    pub performance_mode: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientSettingsPatch {
    pub display_mode: Option<DisplayMode>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub custom_cursor: Option<bool>,
    pub sidebar_animations: Option<bool>,
    pub library_covers: Option<bool>,
    pub site_volume: Option<u8>,
    pub local_songs_folder: Option<String>,
    pub local_skins_folder: Option<String>,
    pub local_saved_songs_folder: Option<String>,
    pub timing_analyzer_exe_path: Option<String>,
    pub beatmap_download_source_mode: Option<BeatmapDownloadSourceMode>,
    pub update_notifications: Option<bool>,
    pub show_fps: Option<bool>,
    pub performance_mode: Option<bool>,
}

impl ClientSettingsPatch {
    pub fn merge(self, current: ClientSettings) -> ClientSettings {
        ClientSettings {
            display_mode: self.display_mode.unwrap_or(current.display_mode),
            width: self.width.unwrap_or(current.width),
            height: self.height.unwrap_or(current.height),
            custom_cursor: self.custom_cursor.unwrap_or(current.custom_cursor),
            sidebar_animations: self
                .sidebar_animations
                .unwrap_or(current.sidebar_animations),
            library_covers: self.library_covers.unwrap_or(current.library_covers),
            site_volume: self.site_volume.unwrap_or(current.site_volume),
            local_songs_folder: self
                .local_songs_folder
                .unwrap_or(current.local_songs_folder),
            local_skins_folder: self
                .local_skins_folder
                .unwrap_or(current.local_skins_folder),
            local_saved_songs_folder: self
                .local_saved_songs_folder
                .unwrap_or(current.local_saved_songs_folder),
            timing_analyzer_exe_path: self
                .timing_analyzer_exe_path
                .unwrap_or(current.timing_analyzer_exe_path),
            beatmap_download_source_mode: self
                .beatmap_download_source_mode
                .unwrap_or(current.beatmap_download_source_mode),
            update_notifications: self
                .update_notifications
                .unwrap_or(current.update_notifications),
            show_fps: self.show_fps.unwrap_or(current.show_fps),
            performance_mode: self.performance_mode.unwrap_or(current.performance_mode),
        }
        .normalized()
    }
}

fn default_width() -> u32 {
    1280
}
fn default_height() -> u32 {
    800
}
fn default_true() -> bool {
    true
}
fn default_site_volume() -> u8 {
    50
}

impl Default for ClientSettings {
    fn default() -> Self {
        Self {
            display_mode: DisplayMode::Windowed,
            width: default_width(),
            height: default_height(),
            custom_cursor: true,
            sidebar_animations: true,
            library_covers: true,
            site_volume: default_site_volume(),
            local_songs_folder: String::new(),
            local_skins_folder: String::new(),
            local_saved_songs_folder: String::new(),
            timing_analyzer_exe_path: String::new(),
            beatmap_download_source_mode: BeatmapDownloadSourceMode::Auto,
            update_notifications: false,
            show_fps: false,
            performance_mode: false,
        }
    }
}

impl ClientSettings {
    pub fn normalized(mut self) -> Self {
        if self.width < 640 || self.width > 8192 {
            self.width = default_width();
        }
        if self.height < 360 || self.height > 4320 {
            self.height = default_height();
        }
        self.site_volume = self.site_volume.min(100);
        self.local_songs_folder = self.local_songs_folder.trim().to_string();
        self.local_skins_folder = self.local_skins_folder.trim().to_string();
        self.local_saved_songs_folder = self.local_saved_songs_folder.trim().to_string();
        self.timing_analyzer_exe_path = self.timing_analyzer_exe_path.trim().to_string();
        self
    }
}

pub fn settings_file_path(data_root: &Path) -> PathBuf {
    data_root.join("settings.json")
}

/// Load `settings.json`; if absent and legacy Qt SQLite DB exists in `data_root`,
/// perform a one-time best-effort migration of client settings, songs/skins folders and volume.
pub fn load_or_migrate_settings(data_root: &Path) -> ClientSettings {
    let path = settings_file_path(data_root);
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(parsed) = serde_json::from_str::<ClientSettings>(&raw) {
            return parsed.normalized();
        }
    }

    let mut migrated = ClientSettings::default();
    if try_migrate_legacy_sqlite(data_root, &mut migrated) {
        let normalized = migrated.normalized();
        let _ = save_settings_atomic(data_root, &normalized);
        return normalized;
    }

    ClientSettings::default()
}

/// Atomically persist `settings.json` (write to temp file in same directory + replace).
pub fn save_settings_atomic(data_root: &Path, settings: &ClientSettings) -> Result<(), String> {
    fs::create_dir_all(data_root).map_err(|e| format!("无法创建数据目录：{e}"))?;
    let normalized = settings.clone().normalized();
    let json =
        serde_json::to_vec_pretty(&normalized).map_err(|e| format!("序列化设置失败：{e}"))?;
    let target = settings_file_path(data_root);
    let seq = SETTINGS_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp = data_root.join(format!("settings.json.tmp.{}.{seq}", std::process::id()));
    fs::write(&temp, &json).map_err(|e| format!("写入临时设置文件失败：{e}"))?;
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING};
        let src_w: Vec<u16> = temp
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let dst_w: Vec<u16> = target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let ok = unsafe { MoveFileExW(src_w.as_ptr(), dst_w.as_ptr(), MOVEFILE_REPLACE_EXISTING) };
        if ok == 0 {
            let err = std::io::Error::last_os_error();
            let _ = fs::remove_file(&temp);
            return Err(format!("保存设置失败：{err}"));
        }
    }
    #[cfg(not(windows))]
    {
        if let Err(rename_err) = fs::rename(&temp, &target) {
            let _ = fs::remove_file(&temp);
            return Err(format!("保存设置失败：{rename_err}"));
        }
    }
    Ok(())
}

fn try_migrate_legacy_sqlite(data_root: &Path, out: &mut ClientSettings) -> bool {
    let candidates = [
        data_root.join("hitsoundbox.db"),
        data_root.join("projects.db"),
        data_root.join("store.sqlite"),
    ];
    let Some(db_path) = candidates.into_iter().find(|p| p.is_file()) else {
        return false;
    };
    let Ok(conn) = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return false;
    };

    let read_setting = |key: &str| -> Option<Vec<u8>> {
        conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
            row.get::<_, Vec<u8>>(0)
        })
        .ok()
        .or_else(|| {
            conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get::<_, String>(0).map(|s| s.into_bytes())
            })
            .ok()
        })
    };

    let mut found_any = false;

    if let Some(bytes) = read_setting("clientSettings/v1") {
        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) {
            found_any = true;
            if let Some(mode) = v.get("displayMode").and_then(|x| x.as_i64()) {
                out.display_mode = match mode {
                    1 => DisplayMode::Maximized,
                    2 => DisplayMode::BorderlessFullscreen,
                    _ => DisplayMode::Windowed,
                };
            }
            if let Some(w) = v.get("width").and_then(|x| x.as_i64()) {
                if (640..=8192).contains(&w) {
                    out.width = w as u32;
                }
            }
            if let Some(h) = v.get("height").and_then(|x| x.as_i64()) {
                if (360..=4320).contains(&h) {
                    out.height = h as u32;
                }
            }
            if let Some(b) = v.get("customCursor").and_then(|x| x.as_bool()) {
                out.custom_cursor = b;
            }
            if let Some(b) = v.get("sidebarAnimations").and_then(|x| x.as_bool()) {
                out.sidebar_animations = b;
            }
            if let Some(b) = v.get("libraryCovers").and_then(|x| x.as_bool()) {
                out.library_covers = b;
            }
        }
    }

    if let Some(bytes) = read_setting("localBeatmapLibrary/songsFolder") {
        if let Ok(s) = String::from_utf8(bytes) {
            if !s.trim().is_empty() {
                out.local_songs_folder = s.trim().to_string();
                found_any = true;
            }
        }
    }

    if let Some(bytes) = read_setting("localSkinLibrary/skinsFolder") {
        if let Ok(s) = String::from_utf8(bytes) {
            if !s.trim().is_empty() {
                out.local_skins_folder = s.trim().to_string();
                found_any = true;
            }
        }
    }

    if let Some(bytes) = read_setting("siteVolume") {
        if let Ok(s) = String::from_utf8(bytes) {
            if let Ok(vol) = s.trim().parse::<u8>() {
                out.site_volume = vol.min(100);
                found_any = true;
            }
        }
    }

    found_any
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_loads_normalized_settings_atomically() {
        let tmp = tempfile::tempdir().unwrap();
        let raw = ClientSettings {
            display_mode: DisplayMode::Maximized,
            width: 100, // invalid -> normalized
            height: 900,
            custom_cursor: false,
            sidebar_animations: true,
            library_covers: false,
            site_volume: 150, // clamped -> 100
            local_songs_folder: "  D:/osu!/Songs  ".into(),
            local_skins_folder: " D:/osu!/Skins ".into(),
            local_saved_songs_folder: "  D:/HitsoundBox/Songs  ".into(),
            timing_analyzer_exe_path: " D:/TimingAnlyz.exe ".into(),
            beatmap_download_source_mode: BeatmapDownloadSourceMode::Auto,
            update_notifications: false,
            show_fps: false,
            performance_mode: false,
        };
        save_settings_atomic(tmp.path(), &raw).unwrap();
        let loaded = load_or_migrate_settings(tmp.path());
        assert_eq!(loaded.display_mode, DisplayMode::Maximized);
        assert_eq!(loaded.width, 1280);
        assert_eq!(loaded.height, 900);
        assert!(!loaded.custom_cursor);
        assert_eq!(loaded.site_volume, 100);
        assert_eq!(loaded.local_songs_folder, "D:/osu!/Songs");
        assert_eq!(loaded.local_skins_folder, "D:/osu!/Skins");
        assert_eq!(loaded.local_saved_songs_folder, "D:/HitsoundBox/Songs");
        assert_eq!(loaded.timing_analyzer_exe_path, "D:/TimingAnlyz.exe");
        let preserved = ClientSettingsPatch::default().merge(loaded);
        assert_eq!(preserved.timing_analyzer_exe_path, "D:/TimingAnlyz.exe");
        let clear: ClientSettingsPatch =
            serde_json::from_str(r#"{"timingAnalyzerExePath":" "}"#).unwrap();
        assert_eq!(clear.merge(preserved).timing_analyzer_exe_path, "");
    }

    #[test]
    fn migrates_legacy_sqlite_settings_once() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("hitsoundbox.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "CREATE TABLE settings (key TEXT PRIMARY KEY, value BLOB NOT NULL)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            (
                "clientSettings/v1",
                br#"{"displayMode":2,"width":1600,"height":900,"customCursor":false,"sidebarAnimations":false,"libraryCovers":true}"#.as_slice(),
            ),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            (
                "localBeatmapLibrary/songsFolder",
                b"C:/osu!/Songs".as_slice(),
            ),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            ("localSkinLibrary/skinsFolder", b"C:/osu!/Skins".as_slice()),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            ("siteVolume", b"65".as_slice()),
        )
        .unwrap();
        drop(conn);

        let loaded = load_or_migrate_settings(tmp.path());
        assert_eq!(loaded.display_mode, DisplayMode::BorderlessFullscreen);
        assert_eq!(loaded.width, 1600);
        assert_eq!(loaded.height, 900);
        assert!(!loaded.custom_cursor);
        assert!(!loaded.sidebar_animations);
        assert_eq!(loaded.local_songs_folder, "C:/osu!/Songs");
        assert_eq!(loaded.local_skins_folder, "C:/osu!/Skins");
        assert_eq!(loaded.site_volume, 65);
        assert!(settings_file_path(tmp.path()).is_file());
    }

    #[test]
    fn beatmap_download_source_mode_aliases_and_roundtrip() {
        for legacy in [
            r#""officialOnly""#,
            r#""mirrorFirst""#,
            r#""minoFirst""#,
            r#""nekohaFirst""#,
            r#""beatconnectFirst""#,
            r#""auto""#,
        ] {
            let parsed: BeatmapDownloadSourceMode = serde_json::from_str(legacy).unwrap();
            assert_eq!(parsed, BeatmapDownloadSourceMode::Auto);
        }
        let relay = BeatmapDownloadSourceMode::CloudRelayFirst;
        assert_eq!(
            serde_json::to_string(&relay).unwrap(),
            r#""cloudRelayFirst""#
        );
        for mode in [
            relay,
            BeatmapDownloadSourceMode::Auto,
            BeatmapDownloadSourceMode::OsuDirectFirst,
        ] {
            let raw = serde_json::to_string(&mode).unwrap();
            let parsed: BeatmapDownloadSourceMode = serde_json::from_str(&raw).unwrap();
            assert_eq!(parsed, mode);
        }
    }

    #[test]
    fn notification_and_fps_settings_default_false_and_merge() {
        let legacy: ClientSettings =
            serde_json::from_str(r#"{"width":1280,"height":800}"#).unwrap();
        assert!(!legacy.update_notifications);
        assert_eq!(legacy.timing_analyzer_exe_path, "");
        assert!(!legacy.show_fps);
        assert!(!legacy.performance_mode);
        assert_eq!(legacy.site_volume, 50);
        assert_eq!(ClientSettings::default().site_volume, 50);

        let patch: ClientSettingsPatch = serde_json::from_str(
            r#"{"updateNotifications":true,"showFps":true,"performanceMode":true}"#,
        )
        .unwrap();
        let merged = patch.merge(legacy);
        assert!(merged.update_notifications);
        assert!(merged.show_fps);
        assert!(merged.performance_mode);
    }
}
