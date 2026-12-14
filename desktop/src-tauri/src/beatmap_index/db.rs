use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use rayon::prelude::*;
use rusqlite::{params, Connection, OpenFlags};

use super::casefold::simple_casefold;
use super::parser::{group_key, DifficultyRow, MAX_BEATMAP_BYTES};

pub const SCHEMA_VERSION: &str = "2";
pub const MAX_INDEX_ROWS: usize = 500_000;
const SQLITE_HEADER_MAGIC: &[u8; 16] = b"SQLite format 3\0";

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DbLoadState {
    Missing,
    Busy,
    Corrupt,
    RootMismatch,
    Valid,
}

fn is_sqlite_busy(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error {
                code: rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked,
                ..
            },
            _
        )
    )
}

fn map_open_err(err: rusqlite::Error) -> DbLoadState {
    if is_sqlite_busy(&err) {
        DbLoadState::Busy
    } else {
        DbLoadState::Corrupt
    }
}

#[derive(Clone, Debug)]
pub struct StoredRow {
    pub id: i64,
    pub row: DifficultyRow,
}

pub struct LoadedCache {
    pub state: DbLoadState,
    pub rows: HashMap<String, StoredRow>,
    pub osu_db_fp: Option<String>,
}

pub struct DbDelta<'a> {
    pub inserted: Vec<&'a DifficultyRow>,
    pub updated: Vec<(i64, &'a DifficultyRow)>,
    pub meta_updated: Vec<(i64, &'a DifficultyRow)>,
    pub deleted_ids: Vec<i64>,
}

impl<'a> DbDelta<'a> {
    pub fn is_empty(&self) -> bool {
        self.inserted.is_empty()
            && self.updated.is_empty()
            && self.meta_updated.is_empty()
            && self.deleted_ids.is_empty()
    }
}

pub fn has_sqlite_header(path: &Path) -> Option<bool> {
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return None,
        Err(_) => return Some(false),
    };
    let mut magic = [0u8; 16];
    if file.read_exact(&mut magic).is_err() {
        return Some(false);
    }
    Some(&magic == SQLITE_HEADER_MAGIC)
}

pub(crate) fn same_songs_root(left: &str, right: &str) -> bool {
    let (left, right) = (Path::new(left), Path::new(right));
    if left == right {
        return true;
    }
    #[cfg(windows)]
    {
        // Respect both ordinary case-insensitive directories and NTFS case-sensitive ones.
        same_file::is_same_file(left, right).unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn open_readonly_validated(
    db_path: &Path,
    expected_root: &str,
) -> Result<Connection, DbLoadState> {
    match has_sqlite_header(db_path) {
        None => return Err(DbLoadState::Missing),
        Some(false) => return Err(DbLoadState::Corrupt),
        Some(true) => {}
    }

    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(map_open_err)?;
    let _ = conn.busy_timeout(Duration::from_millis(1000));

    let version: String = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'schema_version'",
            [],
            |r| r.get(0),
        )
        .map_err(map_open_err)?;
    if version != SCHEMA_VERSION {
        return Err(DbLoadState::Corrupt);
    }

    let stored_root: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'root'", [], |r| {
            r.get(0)
        })
        .map_err(map_open_err)?;
    if !same_songs_root(&stored_root, expected_root) {
        return Err(DbLoadState::RootMismatch);
    }

    // Ensure the FTS5 virtual table is present and healthy.
    let fts_exists: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'beatmaps_fts'",
            [],
            |r| r.get(0),
        )
        .map_err(map_open_err)?;
    if fts_exists != 1 {
        return Err(DbLoadState::Corrupt);
    }

    Ok(conn)
}

pub fn load_cached_rows<F>(db_path: &Path, expected_root: &str, mut is_cancelled: F) -> LoadedCache
where
    F: FnMut() -> bool,
{
    let conn = match open_readonly_validated(db_path, expected_root) {
        Ok(c) => c,
        Err(state) => {
            return LoadedCache {
                state,
                rows: HashMap::new(),
                osu_db_fp: None,
            }
        }
    };

    let osu_db_fp: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = 'osu_db_fp'", [], |r| {
            r.get(0)
        })
        .ok();

    let count: i64 = match conn.query_row("SELECT COUNT(*) FROM beatmaps", [], |r| r.get(0)) {
        Ok(c) if c >= 0 && (c as usize) <= MAX_INDEX_ROWS => c,
        _ => {
            return LoadedCache {
                state: DbLoadState::Corrupt,
                rows: HashMap::new(),
                osu_db_fp: None,
            }
        }
    };

    let mut stmt = match conn.prepare(
        "SELECT id, relative_path, size, modified_ms, md5, \
         audio_path, background_path, title, title_unicode, artist, artist_unicode, \
         creator, version, source, tags, beatmap_id, set_id, mode, \
         ar, cs, od, hp, bpm, bpm_min, bpm_max, length_seconds, drain_seconds, \
         added_ms, stars, status_code, played \
         FROM beatmaps",
    ) {
        Ok(s) => s,
        Err(_) => {
            return LoadedCache {
                state: DbLoadState::Corrupt,
                rows: HashMap::new(),
                osu_db_fp: None,
            }
        }
    };

    let mut rows = HashMap::with_capacity(count as usize);
    let iter = match stmt.query_map([], |r| {
        let id: i64 = r.get(0)?;
        let relative_path: String = r.get(1)?;
        let size: i64 = r.get(2)?;
        let modified_ms: i64 = r.get(3)?;
        let md5_blob: Vec<u8> = r.get(4)?;
        let audio_path: String = r.get(5)?;
        let background_path: String = r.get(6)?;
        let title: String = r.get(7)?;
        let title_unicode: String = r.get(8)?;
        let artist: String = r.get(9)?;
        let artist_unicode: String = r.get(10)?;
        let creator: String = r.get(11)?;
        let version: String = r.get(12)?;
        let source: String = r.get(13)?;
        let tags: String = r.get(14)?;
        let beatmap_id: i64 = r.get(15)?;
        let set_id: i64 = r.get(16)?;
        let mode: i32 = r.get(17)?;
        let ar: f64 = r.get(18)?;
        let cs: f64 = r.get(19)?;
        let od: f64 = r.get(20)?;
        let hp: f64 = r.get(21)?;
        let bpm: f64 = r.get(22)?;
        let bpm_min: f64 = r.get(23)?;
        let bpm_max: f64 = r.get(24)?;
        let length_seconds: f64 = r.get(25)?;
        let drain_seconds: f64 = r.get(26)?;
        let added_ms: Option<i64> = r.get(27)?;
        let stars: Option<f64> = r.get(28)?;
        let status_code: Option<i64> = r.get(29)?;
        let played: Option<i64> = r.get(30)?;
        Ok((
            id,
            relative_path,
            size,
            modified_ms,
            md5_blob,
            audio_path,
            background_path,
            title,
            title_unicode,
            artist,
            artist_unicode,
            creator,
            version,
            source,
            tags,
            beatmap_id,
            set_id,
            mode,
            ar,
            cs,
            od,
            hp,
            bpm,
            bpm_min,
            bpm_max,
            length_seconds,
            drain_seconds,
            added_ms,
            stars,
            status_code,
            played,
        ))
    }) {
        Ok(it) => it,
        Err(_) => {
            return LoadedCache {
                state: DbLoadState::Corrupt,
                rows: HashMap::new(),
                osu_db_fp: None,
            }
        }
    };

    for (idx, item) in iter.enumerate() {
        if (idx & 127) == 0 && is_cancelled() {
            return LoadedCache {
                state: DbLoadState::Valid,
                rows: HashMap::new(),
                osu_db_fp: None,
            };
        }
        let Ok((
            id,
            relative_path,
            size,
            modified_ms,
            md5_blob,
            audio_path,
            background_path,
            title,
            title_unicode,
            artist,
            artist_unicode,
            creator,
            version,
            source,
            tags,
            beatmap_id,
            set_id,
            mode,
            ar,
            cs,
            od,
            hp,
            bpm,
            bpm_min,
            bpm_max,
            length_seconds,
            drain_seconds,
            added_ms,
            stars,
            status_code,
            played,
        )) = item
        else {
            return LoadedCache {
                state: DbLoadState::Corrupt,
                rows: HashMap::new(),
                osu_db_fp: None,
            };
        };

        if relative_path.is_empty()
            || size < 0
            || (size as usize) > MAX_BEATMAP_BYTES
            || md5_blob.len() != 16
            || !(0..=3).contains(&mode)
        {
            return LoadedCache {
                state: DbLoadState::Corrupt,
                rows: HashMap::new(),
                osu_db_fp: None,
            };
        }

        let mut md5 = [0u8; 16];
        md5.copy_from_slice(&md5_blob);
        let row = DifficultyRow {
            relative_path: relative_path.clone(),
            path: String::new(),
            audio_path,
            background_path,
            folder: String::new(),
            set_key: String::new(),
            title,
            title_unicode,
            artist,
            artist_unicode,
            creator,
            version,
            source,
            tags,
            beatmap_id,
            set_id,
            mode,
            ar,
            cs,
            od,
            hp,
            bpm,
            bpm_min,
            bpm_max,
            length_seconds,
            drain_seconds,
            added_ms,
            has_modified: false,
            stars,
            status_code: status_code.and_then(|v| u8::try_from(v).ok()).unwrap_or(0),
            played: played.map(|v| v != 0),
            size,
            modified_ms,
            md5,
        };
        if rows.insert(relative_path, StoredRow { id, row }).is_some() {
            return LoadedCache {
                state: DbLoadState::Corrupt,
                rows: HashMap::new(),
                osu_db_fp: None,
            };
        }
    }

    LoadedCache {
        state: DbLoadState::Valid,
        rows,
        osu_db_fp,
    }
}

/// Fast read-only load of displayable beatmap rows directly from an existing validated SQLite DB
/// without touching `Songs/` or `osu!.db` (used for instant warm-start pagination).
pub fn load_display_rows(
    db_path: &Path,
    expected_root: &str,
) -> Result<(Connection, Vec<DifficultyRow>), DbLoadState> {
    let conn = open_readonly_validated(db_path, expected_root)?;

    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM beatmaps", [], |r| r.get(0))
        .map_err(map_open_err)?;
    if count < 0 || (count as usize) > MAX_INDEX_ROWS {
        return Err(DbLoadState::Corrupt);
    }

    let mut rows = Vec::with_capacity(count as usize);
    {
        let mut stmt = conn
            .prepare(
                "SELECT relative_path, path, folder, set_key, size, modified_ms, \
                 audio_path, background_path, title, title_unicode, artist, artist_unicode, \
                 creator, version, source, tags, beatmap_id, set_id, mode, \
                 ar, cs, od, hp, bpm, bpm_min, bpm_max, length_seconds, drain_seconds, \
                 added_ms, stars, status_code, played \
                 FROM beatmaps",
            )
            .map_err(map_open_err)?;

        let mut iter = stmt.query([]).map_err(map_open_err)?;
        while let Some(r) = iter.next().map_err(map_open_err)? {
            let relative_path: String = r.get(0).map_err(map_open_err)?;
            let mut path: String = r.get(1).map_err(map_open_err)?;
            let mut folder: String = r.get(2).map_err(map_open_err)?;
            let mut set_key: String = r.get(3).map_err(map_open_err)?;
            let size: i64 = r.get(4).map_err(map_open_err)?;
            let modified_ms: i64 = r.get(5).map_err(map_open_err)?;
            let audio_path: String = r.get(6).map_err(map_open_err)?;
            let background_path: String = r.get(7).map_err(map_open_err)?;
            let title: String = r.get(8).map_err(map_open_err)?;
            let title_unicode: String = r.get(9).map_err(map_open_err)?;
            let artist: String = r.get(10).map_err(map_open_err)?;
            let artist_unicode: String = r.get(11).map_err(map_open_err)?;
            let creator: String = r.get(12).map_err(map_open_err)?;
            let version: String = r.get(13).map_err(map_open_err)?;
            let source: String = r.get(14).map_err(map_open_err)?;
            let tags: String = r.get(15).map_err(map_open_err)?;
            let beatmap_id: i64 = r.get(16).map_err(map_open_err)?;
            let set_id: i64 = r.get(17).map_err(map_open_err)?;
            let mode: i32 = r.get(18).map_err(map_open_err)?;
            let ar: f64 = r.get(19).map_err(map_open_err)?;
            let cs: f64 = r.get(20).map_err(map_open_err)?;
            let od: f64 = r.get(21).map_err(map_open_err)?;
            let hp: f64 = r.get(22).map_err(map_open_err)?;
            let bpm: f64 = r.get(23).map_err(map_open_err)?;
            let bpm_min: f64 = r.get(24).map_err(map_open_err)?;
            let bpm_max: f64 = r.get(25).map_err(map_open_err)?;
            let length_seconds: f64 = r.get(26).map_err(map_open_err)?;
            let drain_seconds: f64 = r.get(27).map_err(map_open_err)?;
            let added_ms: Option<i64> = r.get(28).map_err(map_open_err)?;
            let stars: Option<f64> = r.get(29).map_err(map_open_err)?;
            let status_code: Option<i64> = r.get(30).map_err(map_open_err)?;
            let played: Option<i64> = r.get(31).map_err(map_open_err)?;

            if relative_path.is_empty()
                || size < 0
                || (size as usize) > MAX_BEATMAP_BYTES
                || !(0..=3).contains(&mode)
            {
                return Err(DbLoadState::Corrupt);
            }

            if path.is_empty() {
                let root_trim = expected_root.trim_end_matches('/');
                path = format!("{root_trim}/{relative_path}");
            }
            if folder.is_empty() {
                folder = path
                    .rsplit_once('/')
                    .map(|(dir, _)| dir.to_owned())
                    .unwrap_or_else(|| expected_root.to_owned());
            }

            let mut row = DifficultyRow {
                relative_path,
                path,
                audio_path,
                background_path,
                folder,
                set_key: String::new(),
                title,
                title_unicode,
                artist,
                artist_unicode,
                creator,
                version,
                source,
                tags,
                beatmap_id,
                set_id,
                mode,
                ar,
                cs,
                od,
                hp,
                bpm,
                bpm_min,
                bpm_max,
                length_seconds,
                drain_seconds,
                added_ms,
                has_modified: modified_ms != 0,
                stars,
                status_code: status_code.and_then(|v| u8::try_from(v).ok()).unwrap_or(0),
                played: played.map(|v| v != 0),
                size,
                modified_ms,
                md5: [0u8; 16],
            };
            if set_key.is_empty() {
                set_key = group_key(&row);
            }
            row.set_key = set_key;
            rows.push(row);
        }
    }

    Ok((conn, rows))
}

fn create_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE meta (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL
        ) WITHOUT ROWID;

        CREATE TABLE beatmaps (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            relative_path TEXT NOT NULL UNIQUE,
            size INTEGER NOT NULL,
            modified_ms INTEGER NOT NULL,
            md5 BLOB NOT NULL,
            path TEXT NOT NULL,
            folder TEXT NOT NULL,
            set_key TEXT NOT NULL,
            audio_path TEXT NOT NULL,
            background_path TEXT NOT NULL,
            title TEXT NOT NULL,
            title_unicode TEXT NOT NULL,
            artist TEXT NOT NULL,
            artist_unicode TEXT NOT NULL,
            creator TEXT NOT NULL,
            version TEXT NOT NULL,
            source TEXT NOT NULL,
            tags TEXT NOT NULL,
            beatmap_id INTEGER NOT NULL,
            set_id INTEGER NOT NULL,
            mode INTEGER NOT NULL,
            ar REAL NOT NULL,
            cs REAL NOT NULL,
            od REAL NOT NULL,
            hp REAL NOT NULL,
            bpm REAL NOT NULL,
            bpm_min REAL NOT NULL,
            bpm_max REAL NOT NULL,
            length_seconds REAL NOT NULL,
            drain_seconds REAL NOT NULL,
            added_ms INTEGER,
            stars REAL,
            status_code INTEGER,
            played INTEGER
        );

        CREATE VIRTUAL TABLE beatmaps_fts USING fts5(
            title,
            title_unicode,
            artist,
            artist_unicode,
            creator,
            version,
            source,
            tags,
            tokenize='trigram'
        );",
    )
}

fn create_secondary_indexes(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE INDEX idx_beatmaps_mode ON beatmaps(mode);
        CREATE INDEX idx_beatmaps_beatmap_id ON beatmaps(beatmap_id);
        CREATE INDEX idx_beatmaps_set_id ON beatmaps(set_id);
        CREATE INDEX idx_beatmaps_status_code ON beatmaps(status_code);
        CREATE INDEX idx_beatmaps_set_key ON beatmaps(set_key);",
    )
}

fn opt_status(code: u8) -> Option<i64> {
    if code == 0 {
        None
    } else {
        Some(code as i64)
    }
}

fn opt_played(played: Option<bool>) -> Option<i64> {
    played.map(|b| if b { 1 } else { 0 })
}

fn insert_row_and_fts(
    insert_map: &mut rusqlite::Statement<'_>,
    insert_fts: &mut rusqlite::Statement<'_>,
    conn: &Connection,
    row: &DifficultyRow,
) -> rusqlite::Result<()> {
    insert_map.execute(params![
        row.relative_path,
        row.size,
        row.modified_ms,
        row.md5.as_slice(),
        row.path,
        row.folder,
        row.set_key,
        row.audio_path,
        row.background_path,
        row.title,
        row.title_unicode,
        row.artist,
        row.artist_unicode,
        row.creator,
        row.version,
        row.source,
        row.tags,
        row.beatmap_id,
        row.set_id,
        row.mode,
        row.ar,
        row.cs,
        row.od,
        row.hp,
        row.bpm,
        row.bpm_min,
        row.bpm_max,
        row.length_seconds,
        row.drain_seconds,
        row.added_ms,
        row.stars,
        opt_status(row.status_code),
        opt_played(row.played),
    ])?;
    let rowid = conn.last_insert_rowid();
    insert_fts.execute(params![
        rowid,
        simple_casefold(&row.title),
        simple_casefold(&row.title_unicode),
        simple_casefold(&row.artist),
        simple_casefold(&row.artist_unicode),
        simple_casefold(&row.creator),
        simple_casefold(&row.version),
        simple_casefold(&row.source),
        simple_casefold(&row.tags),
    ])?;
    Ok(())
}

#[cfg(windows)]
fn atomic_replace_file(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    fn to_wide(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    let src_w = to_wide(src.as_os_str());
    let dst_w = to_wide(dst.as_os_str());
    let ok = unsafe {
        MoveFileExW(
            src_w.as_ptr(),
            dst_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(windows))]
fn atomic_replace_file(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::rename(src, dst)
}

struct FoldedFtsRow {
    title: String,
    title_unicode: String,
    artist: String,
    artist_unicode: String,
    creator: String,
    version: String,
    source: String,
    tags: String,
}

fn fold_fts_row(row: &DifficultyRow) -> FoldedFtsRow {
    FoldedFtsRow {
        title: simple_casefold(&row.title),
        title_unicode: simple_casefold(&row.title_unicode),
        artist: simple_casefold(&row.artist),
        artist_unicode: simple_casefold(&row.artist_unicode),
        creator: simple_casefold(&row.creator),
        version: simple_casefold(&row.version),
        source: simple_casefold(&row.source),
        tags: simple_casefold(&row.tags),
    }
}

fn insert_row_with_folded_fts(
    insert_map: &mut rusqlite::Statement<'_>,
    insert_fts: &mut rusqlite::Statement<'_>,
    conn: &Connection,
    row: &DifficultyRow,
    folded: &FoldedFtsRow,
) -> rusqlite::Result<()> {
    insert_map.execute(params![
        row.relative_path,
        row.size,
        row.modified_ms,
        row.md5.as_slice(),
        row.path,
        row.folder,
        row.set_key,
        row.audio_path,
        row.background_path,
        row.title,
        row.title_unicode,
        row.artist,
        row.artist_unicode,
        row.creator,
        row.version,
        row.source,
        row.tags,
        row.beatmap_id,
        row.set_id,
        row.mode,
        row.ar,
        row.cs,
        row.od,
        row.hp,
        row.bpm,
        row.bpm_min,
        row.bpm_max,
        row.length_seconds,
        row.drain_seconds,
        row.added_ms,
        row.stars,
        opt_status(row.status_code),
        opt_played(row.played),
    ])?;
    let rowid = conn.last_insert_rowid();
    insert_fts.execute(params![
        rowid,
        folded.title,
        folded.title_unicode,
        folded.artist,
        folded.artist_unicode,
        folded.creator,
        folded.version,
        folded.source,
        folded.tags,
    ])?;
    Ok(())
}

fn rebuild_database<F>(
    db_path: &Path,
    root: &str,
    rows: &[DifficultyRow],
    osu_db_fp: Option<&str>,
    mut is_cancelled: F,
) -> Result<bool, String>
where
    F: FnMut() -> bool,
{
    if rows.len() > MAX_INDEX_ROWS || is_cancelled() {
        return Ok(false);
    }
    // Pre-compute case-folded FTS5 strings in parallel via rayon before entering the write tx.
    let folded_rows: Vec<FoldedFtsRow> = if rows.len() >= 256 {
        rows.par_iter().map(fold_fts_row).collect()
    } else {
        rows.iter().map(fold_fts_row).collect()
    };
    if is_cancelled() {
        return Ok(false);
    }

    let parent = db_path
        .parent()
        .ok_or_else(|| "invalid database path".to_owned())?;
    let file_name = db_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("beatmaps.idx");
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = parent.join(format!("{file_name}.tmp.{}.{seq}", std::process::id()));
    let _ = fs::remove_file(&temp_path);

    let write_res: Result<bool, String> = (|| {
        let mut conn = Connection::open_with_flags(
            &temp_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| e.to_string())?;
        conn.execute_batch(
            "PRAGMA journal_mode = OFF;
             PRAGMA synchronous = OFF;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -32768;
             PRAGMA page_size = 4096;",
        )
        .map_err(|e| e.to_string())?;
        create_tables(&conn).map_err(|e| e.to_string())?;

        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO meta(key, value) VALUES ('schema_version', ?1), ('root', ?2)",
            params![SCHEMA_VERSION, root],
        )
        .map_err(|e| e.to_string())?;
        if let Some(fp) = osu_db_fp {
            tx.execute(
                "INSERT INTO meta(key, value) VALUES ('osu_db_fp', ?1)",
                params![fp],
            )
            .map_err(|e| e.to_string())?;
        }

        {
            let mut insert_map = tx
                .prepare(
                    "INSERT INTO beatmaps (
                        relative_path, size, modified_ms, md5, path, folder, set_key,
                        audio_path, background_path, title, title_unicode, artist, artist_unicode,
                        creator, version, source, tags, beatmap_id, set_id, mode,
                        ar, cs, od, hp, bpm, bpm_min, bpm_max, length_seconds, drain_seconds,
                        added_ms, stars, status_code, played
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                        ?8, ?9, ?10, ?11, ?12, ?13,
                        ?14, ?15, ?16, ?17, ?18, ?19, ?20,
                        ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29,
                        ?30, ?31, ?32, ?33
                    )",
                )
                .map_err(|e| e.to_string())?;
            let mut insert_fts = tx
                .prepare(
                    "INSERT INTO beatmaps_fts (
                        rowid, title, title_unicode, artist, artist_unicode,
                        creator, version, source, tags
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(|e| e.to_string())?;

            for (i, (row, folded)) in rows.iter().zip(folded_rows.iter()).enumerate() {
                if (i & 255) == 0 && is_cancelled() {
                    return Ok(false);
                }
                insert_row_with_folded_fts(&mut insert_map, &mut insert_fts, &tx, row, folded)
                    .map_err(|e| e.to_string())?;
            }
        }

        if is_cancelled() {
            return Ok(false);
        }
        create_secondary_indexes(&tx).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        // Ensure journal mode is DELETE cleanly before closing.
        let _ = conn.execute_batch("PRAGMA journal_mode = DELETE;");
        Ok(true)
    })();

    match write_res {
        Ok(true) => {
            if let Ok(file) = File::open(&temp_path) {
                let _ = file.sync_all();
            }
            if let Err(err) = atomic_replace_file(&temp_path, db_path) {
                let _ = fs::remove_file(&temp_path);
                return Err(err.to_string());
            }
            Ok(true)
        }
        Ok(false) => {
            let _ = fs::remove_file(&temp_path);
            Ok(false)
        }
        Err(err) => {
            let _ = fs::remove_file(&temp_path);
            Err(err)
        }
    }
}

/// Apply incremental changes to an existing valid SQLite FTS5 DB, or rebuild if
/// missing / corrupt / switched root. Returns `Ok(true)` if disk was updated.
pub fn sync_database<F>(
    db_path: &Path,
    root: &str,
    load_state: DbLoadState,
    all_rows: &[DifficultyRow],
    delta: &DbDelta<'_>,
    is_cancelled: F,
) -> Result<bool, String>
where
    F: FnMut() -> bool,
{
    sync_database_with_meta(
        db_path,
        root,
        load_state,
        all_rows,
        delta,
        None,
        false,
        is_cancelled,
    )
}

/// Same as `sync_database`, while optionally persisting the `osu!.db` fingerprint in `meta`.
#[allow(clippy::too_many_arguments)]
pub fn sync_database_with_meta<F>(
    db_path: &Path,
    root: &str,
    load_state: DbLoadState,
    all_rows: &[DifficultyRow],
    delta: &DbDelta<'_>,
    osu_db_fp: Option<&str>,
    osu_db_fp_changed: bool,
    mut is_cancelled: F,
) -> Result<bool, String>
where
    F: FnMut() -> bool,
{
    if all_rows.len() > MAX_INDEX_ROWS || is_cancelled() {
        return Ok(false);
    }

    if load_state != DbLoadState::Valid {
        return rebuild_database(db_path, root, all_rows, osu_db_fp, is_cancelled);
    }

    if delta.is_empty() && !osu_db_fp_changed {
        return Ok(false);
    }

    let mut conn = match Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        Ok(c) => c,
        Err(_) => return rebuild_database(db_path, root, all_rows, osu_db_fp, is_cancelled),
    };
    let _ = conn.busy_timeout(Duration::from_millis(2000));
    if conn
        .execute_batch(
            "PRAGMA journal_mode = DELETE;
             PRAGMA synchronous = NORMAL;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -16384;",
        )
        .is_err()
    {
        drop(conn);
        return rebuild_database(db_path, root, all_rows, osu_db_fp, is_cancelled);
    }

    let incremental_res: rusqlite::Result<bool> = (|| {
        let tx = conn.transaction()?;

        if osu_db_fp_changed {
            if let Some(fp) = osu_db_fp {
                tx.execute(
                    "INSERT OR REPLACE INTO meta(key, value) VALUES ('osu_db_fp', ?1)",
                    params![fp],
                )?;
            }
        }

        if !delta.deleted_ids.is_empty() {
            let mut del_fts = tx.prepare("DELETE FROM beatmaps_fts WHERE rowid = ?1")?;
            let mut del_map = tx.prepare("DELETE FROM beatmaps WHERE id = ?1")?;
            for (i, &id) in delta.deleted_ids.iter().enumerate() {
                if (i & 255) == 0 && is_cancelled() {
                    return Ok(false);
                }
                del_fts.execute(params![id])?;
                del_map.execute(params![id])?;
            }
        }

        if !delta.updated.is_empty() {
            let mut upd_map = tx.prepare(
                "UPDATE beatmaps SET
                    size = ?2, modified_ms = ?3, md5 = ?4, path = ?5, folder = ?6, set_key = ?7,
                    audio_path = ?8, background_path = ?9, title = ?10, title_unicode = ?11,
                    artist = ?12, artist_unicode = ?13, creator = ?14, version = ?15,
                    source = ?16, tags = ?17, beatmap_id = ?18, set_id = ?19, mode = ?20,
                    ar = ?21, cs = ?22, od = ?23, hp = ?24, bpm = ?25, bpm_min = ?26,
                    bpm_max = ?27, length_seconds = ?28, drain_seconds = ?29,
                    added_ms = ?30, stars = ?31, status_code = ?32, played = ?33
                 WHERE id = ?1",
            )?;
            let mut del_fts = tx.prepare("DELETE FROM beatmaps_fts WHERE rowid = ?1")?;
            let mut ins_fts = tx.prepare(
                "INSERT INTO beatmaps_fts (
                    rowid, title, title_unicode, artist, artist_unicode,
                    creator, version, source, tags
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )?;
            for (i, &(id, row)) in delta.updated.iter().enumerate() {
                if (i & 255) == 0 && is_cancelled() {
                    return Ok(false);
                }
                upd_map.execute(params![
                    id,
                    row.size,
                    row.modified_ms,
                    row.md5.as_slice(),
                    row.path,
                    row.folder,
                    row.set_key,
                    row.audio_path,
                    row.background_path,
                    row.title,
                    row.title_unicode,
                    row.artist,
                    row.artist_unicode,
                    row.creator,
                    row.version,
                    row.source,
                    row.tags,
                    row.beatmap_id,
                    row.set_id,
                    row.mode,
                    row.ar,
                    row.cs,
                    row.od,
                    row.hp,
                    row.bpm,
                    row.bpm_min,
                    row.bpm_max,
                    row.length_seconds,
                    row.drain_seconds,
                    row.added_ms,
                    row.stars,
                    opt_status(row.status_code),
                    opt_played(row.played),
                ])?;
                del_fts.execute(params![id])?;
                ins_fts.execute(params![
                    id,
                    simple_casefold(&row.title),
                    simple_casefold(&row.title_unicode),
                    simple_casefold(&row.artist),
                    simple_casefold(&row.artist_unicode),
                    simple_casefold(&row.creator),
                    simple_casefold(&row.version),
                    simple_casefold(&row.source),
                    simple_casefold(&row.tags),
                ])?;
            }
        }

        if !delta.meta_updated.is_empty() {
            let mut upd_meta = tx.prepare(
                "UPDATE beatmaps SET
                    path = ?2, folder = ?3, set_key = ?4,
                    added_ms = ?5, stars = ?6, status_code = ?7, played = ?8
                 WHERE id = ?1",
            )?;
            for (i, &(id, row)) in delta.meta_updated.iter().enumerate() {
                if (i & 255) == 0 && is_cancelled() {
                    return Ok(false);
                }
                upd_meta.execute(params![
                    id,
                    row.path,
                    row.folder,
                    row.set_key,
                    row.added_ms,
                    row.stars,
                    opt_status(row.status_code),
                    opt_played(row.played),
                ])?;
            }
        }

        if !delta.inserted.is_empty() {
            let mut insert_map = tx.prepare(
                "INSERT INTO beatmaps (
                    relative_path, size, modified_ms, md5, path, folder, set_key,
                    audio_path, background_path, title, title_unicode, artist, artist_unicode,
                    creator, version, source, tags, beatmap_id, set_id, mode,
                    ar, cs, od, hp, bpm, bpm_min, bpm_max, length_seconds, drain_seconds,
                    added_ms, stars, status_code, played
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, ?10, ?11, ?12, ?13,
                    ?14, ?15, ?16, ?17, ?18, ?19, ?20,
                    ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29,
                    ?30, ?31, ?32, ?33
                )",
            )?;
            let mut insert_fts = tx.prepare(
                "INSERT INTO beatmaps_fts (
                    rowid, title, title_unicode, artist, artist_unicode,
                    creator, version, source, tags
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )?;
            for (i, row) in delta.inserted.iter().enumerate() {
                if (i & 255) == 0 && is_cancelled() {
                    return Ok(false);
                }
                insert_row_and_fts(&mut insert_map, &mut insert_fts, &tx, row)?;
            }
        }

        if is_cancelled() {
            return Ok(false);
        }
        tx.commit()?;
        Ok(true)
    })();

    match incremental_res {
        Ok(written) => Ok(written),
        Err(_) => {
            drop(conn);
            rebuild_database(db_path, root, all_rows, osu_db_fp, is_cancelled)
        }
    }
}
