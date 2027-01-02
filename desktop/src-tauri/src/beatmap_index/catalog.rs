use std::cmp::Ordering;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use rusqlite::Connection;

use super::casefold::simple_casefold;
use super::parser::DifficultyRow;
use super::query::{execute_query, execute_query_over_rows, QueryOutput};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SortKey {
    Title,
    Artist,
    Creator,
    Bpm,
    Length,
    Stars,
    Added,
    Modified,
}

impl SortKey {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "artist" => Self::Artist,
            "creator" => Self::Creator,
            "bpm" => Self::Bpm,
            "length" => Self::Length,
            "stars" => Self::Stars,
            "added" => Self::Added,
            "modified" => Self::Modified,
            _ => Self::Title,
        }
    }
}

#[inline]
pub fn display_title(row: &DifficultyRow) -> &str {
    if !row.title_unicode.is_empty() {
        row.title_unicode.as_str()
    } else if !row.title.is_empty() {
        row.title.as_str()
    } else {
        "未命名谱面"
    }
}

#[inline]
pub fn display_artist(row: &DifficultyRow) -> &str {
    if !row.artist_unicode.is_empty() {
        row.artist_unicode.as_str()
    } else if !row.artist.is_empty() {
        row.artist.as_str()
    } else {
        "未知艺术家"
    }
}

/// Zero-allocation natural numeric comparison over already case-folded UTF-8 strings.
/// Matches `localeCompare(..., { numeric: true, sensitivity: 'base' })` numeric-chunk ordering
/// without constructing `Intl.Collator` on the JS main thread.
pub fn natural_cmp_folded(a: &str, b: &str) -> Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut ia = 0usize;
    let mut ib = 0usize;

    while ia < ab.len() && ib < bb.len() {
        let da = ab[ia].is_ascii_digit();
        let db = bb[ib].is_ascii_digit();
        if da && db {
            let sa = ia;
            while ia < ab.len() && ab[ia].is_ascii_digit() {
                ia += 1;
            }
            let sb = ib;
            while ib < bb.len() && bb[ib].is_ascii_digit() {
                ib += 1;
            }
            let trim_a = {
                let mut t = sa;
                while t < ia && ab[t] == b'0' {
                    t += 1;
                }
                &ab[t..ia]
            };
            let trim_b = {
                let mut t = sb;
                while t < ib && bb[t] == b'0' {
                    t += 1;
                }
                &bb[t..ib]
            };
            match trim_a.len().cmp(&trim_b.len()) {
                Ordering::Equal => match trim_a.cmp(trim_b) {
                    Ordering::Equal => {
                        // Shorter raw digit run (fewer leading zeros) first for deterministic order
                        match (ia - sa).cmp(&(ib - sb)) {
                            Ordering::Equal => continue,
                            other => return other,
                        }
                    }
                    other => return other,
                },
                other => return other,
            }
        }

        // Compare one Unicode scalar value at a time when outside numeric runs.
        let ca = a[ia..].chars().next().unwrap();
        let cb = b[ib..].chars().next().unwrap();
        match ca.cmp(&cb) {
            Ordering::Equal => {
                ia += ca.len_utf8();
                ib += cb.len_utf8();
            }
            other => return other,
        }
    }

    ab.len().cmp(&bb.len())
}

#[inline]
fn cmp_f64_desc(a: f64, b: f64) -> Ordering {
    // NaN sorts after finite numbers.
    match (a.is_finite(), b.is_finite()) {
        (true, true) => b.total_cmp(&a),
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        (false, false) => Ordering::Equal,
    }
}

#[derive(Clone, Debug)]
pub struct IndexedBeatmapSet {
    pub set_key: String,
    pub difficulties: Vec<Arc<DifficultyRow>>,
    pub cover_diff_idx: usize,
    pub max_stars: f64,
    pub added_ms: i64,
    pub modified_ms: i64,
    title_folded: String,
    artist_folded: String,
    creator_folded: String,
}

impl IndexedBeatmapSet {
    pub fn representative(&self) -> &DifficultyRow {
        &self.difficulties[0]
    }

    pub fn cover_diff(&self) -> &DifficultyRow {
        &self.difficulties[self.cover_diff_idx]
    }

    fn from_difficulties(set_key: String, mut diffs: Vec<Arc<DifficultyRow>>) -> Self {
        if diffs.len() > 1 {
            // Sort diffs by (mode ASC, stars ASC NULLS LAST, version natural ASC).
            let mut keyed: Vec<(Arc<DifficultyRow>, String)> = diffs
                .into_iter()
                .map(|d| {
                    let vf = simple_casefold(&d.version);
                    (d, vf)
                })
                .collect();
            keyed.sort_by(|(a, af), (b, bf)| {
                if a.mode != b.mode {
                    return a.mode.cmp(&b.mode);
                }
                match (a.stars, b.stars) {
                    (Some(sa), Some(sb)) => match sa.total_cmp(&sb) {
                        Ordering::Equal => {}
                        other => return other,
                    },
                    (Some(_), None) => return Ordering::Less,
                    (None, Some(_)) => return Ordering::Greater,
                    (None, None) => {}
                }
                natural_cmp_folded(af, bf).then_with(|| a.path.cmp(&b.path))
            });
            diffs = keyed.into_iter().map(|(d, _)| d).collect();
        }

        Self::from_sorted(set_key, diffs)
    }

    // Filtering a catalog preserves difficulty order; only recompute aggregate metadata.
    fn from_sorted(set_key: String, diffs: Vec<Arc<DifficultyRow>>) -> Self {
        let mut max_stars = -1.0_f64;
        let mut added_ms = 0_i64;
        let mut modified_ms = 0_i64;
        let mut cover_diff_idx = 0usize;
        let mut has_cover = !diffs[0].background_path.is_empty();

        for (idx, d) in diffs.iter().enumerate() {
            if let Some(s) = d.stars {
                if s.is_finite() && s > max_stars {
                    max_stars = s;
                }
            }
            if let Some(a) = d.added_ms {
                if a != 0 && (added_ms == 0 || a < added_ms) {
                    added_ms = a;
                }
            }
            if d.has_modified && d.modified_ms > modified_ms {
                modified_ms = d.modified_ms;
            }
            if !has_cover && !d.background_path.is_empty() {
                cover_diff_idx = idx;
                has_cover = true;
            }
        }

        let rep = &diffs[0];
        let title_folded = simple_casefold(display_title(rep));
        let artist_folded = simple_casefold(display_artist(rep));
        let creator_folded = simple_casefold(&rep.creator);

        Self {
            set_key,
            difficulties: diffs,
            cover_diff_idx,
            max_stars,
            added_ms,
            modified_ms,
            title_folded,
            artist_folded,
            creator_folded,
        }
    }

    fn cmp_by(&self, other: &Self, sort_by: SortKey) -> Ordering {
        let ra = self.representative();
        let rb = other.representative();
        let primary = match sort_by {
            SortKey::Title => natural_cmp_folded(&self.title_folded, &other.title_folded),
            SortKey::Artist => natural_cmp_folded(&self.artist_folded, &other.artist_folded),
            SortKey::Creator => natural_cmp_folded(&self.creator_folded, &other.creator_folded),
            SortKey::Bpm => cmp_f64_desc(ra.bpm, rb.bpm),
            SortKey::Length => cmp_f64_desc(ra.length_seconds, rb.length_seconds),
            SortKey::Stars => cmp_f64_desc(self.max_stars, other.max_stars),
            SortKey::Added => other.added_ms.cmp(&self.added_ms),
            SortKey::Modified => other.modified_ms.cmp(&self.modified_ms),
        };
        if primary != Ordering::Equal {
            return primary;
        }
        natural_cmp_folded(&self.title_folded, &other.title_folded)
            .then_with(|| self.set_key.cmp(&other.set_key))
    }
}

struct CachedFilteredResult {
    key: String,
    sets: Arc<Vec<Arc<IndexedBeatmapSet>>>,
    total_diffs: usize,
    used_fts: bool,
}

// Retain only groups actually published in summary pages. Detail reads reuse those
// exact filtered, sorted Arc rows, including preview or FTS-specific matches.
struct PublishedView {
    query: String,
    groups: HashMap<String, Arc<IndexedBeatmapSet>>,
}

fn query_key(expression: &str, mode: i32, status: u8, sort: SortKey) -> String {
    format!("{}\0{mode}\0{status}\0{sort:?}", expression.trim())
}

pub struct CatalogPageOutput {
    pub sets: Vec<Arc<IndexedBeatmapSet>>,
    pub total_sets: usize,
    pub total_diffs: usize,
    pub error: String,
    pub used_fts: bool,
}

/// In-memory grouped beatmap catalog held in `AppState` for instant O(1) pagination,
/// sorting, and mode/status/search filtering without transferring tens of thousands
/// of rows over Tauri IPC.
pub struct BeatmapCatalog {
    pub root: String,
    pub revision: u64,
    pub is_preview: bool,
    // Only attach a reader at publication. After a write starts, even a cancelled
    // scan may have advanced SQLite beyond these rows. Never reopen by root alone.
    reader: Mutex<Option<Connection>>,
    all_sets: Vec<Arc<IndexedBeatmapSet>>,
    path_index: HashMap<String, Vec<(usize, usize)>>,
    total_diffs: usize,
    sorted_orders: Mutex<HashMap<SortKey, Arc<Vec<usize>>>>,
    last_filtered: Mutex<Option<CachedFilteredResult>>,
    published_views: Mutex<VecDeque<PublishedView>>,
}

impl BeatmapCatalog {
    pub fn from_rows(
        root: String,
        revision: u64,
        is_preview: bool,
        rows: Vec<DifficultyRow>,
    ) -> Self {
        let total_diffs = rows.len();
        let mut grouped: HashMap<String, Vec<Arc<DifficultyRow>>> =
            HashMap::with_capacity((total_diffs / 3).max(16));
        for row in rows {
            grouped
                .entry(row.set_key.clone())
                .or_default()
                .push(Arc::new(row));
        }

        let mut all_sets: Vec<Arc<IndexedBeatmapSet>> = grouped
            .into_iter()
            .filter(|(_, diffs)| !diffs.is_empty())
            .map(|(set_key, diffs)| Arc::new(IndexedBeatmapSet::from_difficulties(set_key, diffs)))
            .collect();

        // Pre-sort by default Title order so the initial warm page needs zero extra sort work.
        all_sets.sort_by(|a, b| a.cmp_by(b, SortKey::Title));
        let mut path_index: HashMap<String, Vec<(usize, usize)>> =
            HashMap::with_capacity(total_diffs);
        for (set_idx, set) in all_sets.iter().enumerate() {
            for (diff_idx, diff) in set.difficulties.iter().enumerate() {
                path_index
                    .entry(diff.path.clone())
                    .or_default()
                    .push((set_idx, diff_idx));
            }
        }
        let default_order: Arc<Vec<usize>> = Arc::new((0..all_sets.len()).collect());
        let mut orders = HashMap::with_capacity(4);
        orders.insert(SortKey::Title, default_order);

        Self {
            root,
            revision,
            is_preview,
            reader: Mutex::new(None),
            all_sets,
            path_index,
            total_diffs,
            sorted_orders: Mutex::new(orders),
            last_filtered: Mutex::new(None),
            published_views: Mutex::new(VecDeque::new()),
        }
    }

    pub fn attach_reader(&self, connection: Connection) {
        *self.reader.lock().unwrap_or_else(|e| e.into_inner()) = Some(connection);
    }

    pub fn invalidate_reader(&self) {
        self.reader.lock().unwrap_or_else(|e| e.into_inner()).take();
    }

    pub fn db_ready(&self) -> bool {
        self.reader.lock().is_ok_and(|r| r.is_some())
    }

    pub fn can_reuse(&self, root: &str) -> bool {
        !self.is_preview && self.db_ready() && super::db::same_songs_root(&self.root, root)
    }

    pub fn with_reader<T>(&self, run: impl FnOnce(Option<&Connection>) -> T) -> T {
        let reader = self.reader.lock().unwrap_or_else(|e| e.into_inner());
        run(reader.as_ref())
    }

    pub fn query_paths(
        &self,
        connection: Option<&Connection>,
        expression: &str,
        mode: i32,
        status: u8,
    ) -> Result<QueryOutput, String> {
        if let Some(conn) = connection {
            return execute_query(conn, expression, mode, status);
        }
        let rows = self
            .all_sets
            .iter()
            .flat_map(|s| s.difficulties.iter().map(Arc::as_ref));
        Ok(execute_query_over_rows(rows, expression, mode, status))
    }

    pub fn publish_groups(
        &self,
        expression: &str,
        mode: i32,
        status: u8,
        sort: SortKey,
        groups: &[Arc<IndexedBeatmapSet>],
    ) -> Result<(), String> {
        if groups.is_empty() {
            return Ok(());
        }
        let key = query_key(expression, mode, status, sort);
        let mut views = self
            .published_views
            .lock()
            .map_err(|_| "索引分页锁异常".to_string())?;
        let mut view = views
            .iter()
            .position(|v| v.query == key)
            .and_then(|i| views.remove(i))
            .unwrap_or_else(|| PublishedView {
                query: key,
                groups: HashMap::new(),
            });
        for group in groups {
            view.groups
                .entry(group.set_key.clone())
                .or_insert_with(|| group.clone());
        }
        views.push_front(view);
        views.truncate(3);
        Ok(())
    }

    pub fn published_group(
        &self,
        expression: &str,
        mode: i32,
        status: u8,
        sort: SortKey,
        set_key: &str,
    ) -> Option<Arc<IndexedBeatmapSet>> {
        let key = query_key(expression, mode, status, sort);
        self.published_views
            .lock()
            .ok()?
            .iter()
            .find(|v| v.query == key)?
            .groups
            .get(set_key)
            .cloned()
    }

    pub fn total_sets(&self) -> usize {
        self.all_sets.len()
    }

    pub fn total_diffs(&self) -> usize {
        self.total_diffs
    }

    fn unfiltered_order(&self, sort_by: SortKey) -> Arc<Vec<usize>> {
        if let Ok(guard) = self.sorted_orders.lock() {
            if let Some(existing) = guard.get(&sort_by) {
                return existing.clone();
            }
        }
        let mut indices: Vec<usize> = (0..self.all_sets.len()).collect();
        indices.sort_by(|&ia, &ib| self.all_sets[ia].cmp_by(&self.all_sets[ib], sort_by));
        let arc = Arc::new(indices);
        if let Ok(mut guard) = self.sorted_orders.lock() {
            guard.insert(sort_by, arc.clone());
        }
        arc
    }

    fn group_paths(
        &self,
        paths: &[String],
        sort_by: SortKey,
    ) -> (Vec<Arc<IndexedBeatmapSet>>, usize) {
        let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
        for path in paths {
            if let Some(positions) = self.path_index.get(path) {
                for &(set_idx, diff_idx) in positions {
                    groups.entry(set_idx).or_default().push(diff_idx);
                }
            }
        }
        let mut filtered = Vec::with_capacity(groups.len());
        let mut count = 0;
        for (set_idx, mut indices) in groups {
            let set = &self.all_sets[set_idx];
            indices.sort_unstable();
            indices.dedup();
            count += indices.len();
            if indices.len() == set.difficulties.len() {
                filtered.push(Arc::clone(set));
            } else {
                let matches = indices
                    .into_iter()
                    .map(|i| Arc::clone(&set.difficulties[i]))
                    .collect();
                filtered.push(Arc::new(IndexedBeatmapSet::from_sorted(
                    set.set_key.clone(),
                    matches,
                )));
            }
        }
        filtered.sort_by(|a, b| a.cmp_by(b, sort_by));
        (filtered, count)
    }

    pub fn query_page_with_reader(
        &self,
        expression: &str,
        mode_filter: i32,
        status_filter: u8,
        sort_by: SortKey,
        offset: usize,
        limit: usize,
    ) -> Result<CatalogPageOutput, String> {
        if expression.trim().is_empty() {
            return self.query_page(
                None,
                expression,
                mode_filter,
                status_filter,
                sort_by,
                offset,
                limit,
            );
        }
        self.page_with_query(
            expression,
            mode_filter,
            status_filter,
            sort_by,
            (offset, limit),
            |term| {
                let result = self.with_reader(|conn| {
                    conn.map(|db| execute_query(db, term, mode_filter, status_filter))
                });
                result.unwrap_or_else(|| self.query_paths(None, term, mode_filter, status_filter))
            },
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn query_page(
        &self,
        conn: Option<&Connection>,
        expression: &str,
        mode_filter: i32,
        status_filter: u8,
        sort_by: SortKey,
        offset: usize,
        limit: usize,
    ) -> Result<CatalogPageOutput, String> {
        self.page_with_query(
            expression,
            mode_filter,
            status_filter,
            sort_by,
            (offset, limit),
            |term| self.query_paths(conn, term, mode_filter, status_filter),
        )
    }

    fn page_with_query(
        &self,
        expression: &str,
        mode_filter: i32,
        status_filter: u8,
        sort_by: SortKey,
        (offset, limit): (usize, usize),
        query: impl FnOnce(&str) -> Result<QueryOutput, String>,
    ) -> Result<CatalogPageOutput, String> {
        let trimmed = expression.trim();
        let clamped_limit = limit.clamp(1, 200);
        let has_mode = (0..=3).contains(&mode_filter);
        let has_status = status_filter > 0;

        // Fast path 1: no filter at all -> O(1) slice from cached sort order.
        if trimmed.is_empty() && !has_mode && !has_status {
            let order = self.unfiltered_order(sort_by);
            let total_sets = order.len();
            let start = offset.min(total_sets);
            let end = start.saturating_add(clamped_limit).min(total_sets);
            let sets = order[start..end]
                .iter()
                .map(|&idx| self.all_sets[idx].clone())
                .collect();
            return Ok(CatalogPageOutput {
                sets,
                total_sets,
                total_diffs: self.total_diffs,
                error: String::new(),
                used_fts: false,
            });
        }

        // Check cached filtered result so scrolling pages 2..N is O(1).
        let cache_key = query_key(trimmed, mode_filter, status_filter, sort_by);
        if let Ok(guard) = self.last_filtered.lock() {
            if let Some(cached) = guard.as_ref() {
                if cached.key == cache_key {
                    let total_sets = cached.sets.len();
                    let start = offset.min(total_sets);
                    let end = start.saturating_add(clamped_limit).min(total_sets);
                    return Ok(CatalogPageOutput {
                        sets: cached.sets[start..end].to_vec(),
                        total_sets,
                        total_diffs: cached.total_diffs,
                        error: String::new(),
                        used_fts: cached.used_fts,
                    });
                }
            }
        }

        let (matched_sets, total_diffs, used_fts) = if trimmed.is_empty() {
            // Fast path 2: mode/status dropdown filter only -> scan in-memory sets directly (<1ms).
            let mut filtered = Vec::new();
            let mut diffs_count = 0usize;
            for set in &self.all_sets {
                let matches = |d: &&Arc<DifficultyRow>| {
                    (!has_mode || d.mode == mode_filter)
                        && (!has_status || d.status_code == status_filter)
                };
                let n = set.difficulties.iter().filter(matches).count();
                diffs_count += n;
                if n == set.difficulties.len() {
                    filtered.push(Arc::clone(set));
                } else if n != 0 {
                    let matching = set.difficulties.iter().filter(matches).cloned().collect();
                    filtered.push(Arc::new(IndexedBeatmapSet::from_sorted(
                        set.set_key.clone(),
                        matching,
                    )));
                }
            }
            filtered.sort_by(|a, b| a.cmp_by(b, sort_by));
            (filtered, diffs_count, false)
        } else {
            // Text / osu! syntax expression: use SQLite FTS5 when available, else exact in-memory fallback.
            let qout = query(trimmed)?;
            if !qout.error.is_empty() {
                return Ok(CatalogPageOutput {
                    sets: Vec::new(),
                    total_sets: 0,
                    total_diffs: 0,
                    error: qout.error,
                    used_fts: qout.used_fts,
                });
            }
            if qout.paths.is_empty() {
                return Ok(CatalogPageOutput {
                    sets: Vec::new(),
                    total_sets: 0,
                    total_diffs: 0,
                    error: String::new(),
                    used_fts: qout.used_fts,
                });
            }

            let (filtered, diffs_count) = self.group_paths(&qout.paths, sort_by);
            (filtered, diffs_count, qout.used_fts)
        };

        let sets_arc = Arc::new(matched_sets);
        let total_sets = sets_arc.len();
        let start = offset.min(total_sets);
        let end = start.saturating_add(clamped_limit).min(total_sets);
        let page = sets_arc[start..end].to_vec();

        if let Ok(mut guard) = self.last_filtered.lock() {
            *guard = Some(CachedFilteredResult {
                key: cache_key,
                sets: sets_arc,
                total_diffs,
                used_fts,
            });
        }

        Ok(CatalogPageOutput {
            sets: page,
            total_sets,
            total_diffs,
            error: String::new(),
            used_fts,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_search_keeps_all_sets_sharing_a_path() {
        let first = make_row("a", "Shared", "Easy", 0, Some(1.0));
        let mut second = make_row("b", "Shared", "Hard", 0, Some(4.0));
        second.path.clone_from(&first.path);
        let cat = BeatmapCatalog::from_rows("Songs".into(), 1, false, vec![first, second]);
        let page = cat
            .query_page_with_reader("Shared", -1, 0, SortKey::Title, 0, 10)
            .unwrap();
        assert_eq!(page.total_diffs, 2);
        assert_eq!(page.total_sets, 2);
        assert_eq!(page.sets[0].set_key, "a");
        assert_eq!(page.sets[1].set_key, "b");
    }

    #[test]
    fn indexed_paths_preserve_sorted_difficulties_and_cover() {
        let mut hard = make_row("z", "Zebra", "Hard", 0, Some(5.0));
        hard.background_path = "cover.jpg".into();
        let cat = BeatmapCatalog::from_rows(
            "Songs".into(),
            1,
            false,
            vec![
                hard,
                make_row("z", "Zebra", "Easy", 0, Some(1.0)),
                make_row("a", "Apple", "Other", 0, None),
                make_row("z", "Zebra", "Normal", 0, Some(3.0)),
            ],
        );
        let diffs = &cat.all_sets[1].difficulties;
        let (sets, count) = cat.group_paths(
            &[
                diffs[2].path.clone(),
                diffs[1].path.clone(),
                diffs[2].path.clone(),
                "missing".into(),
            ],
            SortKey::Title,
        );
        assert_eq!(count, 2);
        assert_eq!(sets.len(), 1);
        assert!(Arc::ptr_eq(&sets[0].difficulties[0], &diffs[1]));
        assert_eq!(sets[0].cover_diff().version, "Hard");
        let page = cat
            .query_page_with_reader("Zebra", -1, 0, SortKey::Title, 0, 10)
            .unwrap();
        assert_eq!(page.total_diffs, 3);
        assert!(Arc::ptr_eq(&page.sets[0], &cat.all_sets[1]));
    }

    fn make_row(
        set_key: &str,
        title: &str,
        version: &str,
        mode: i32,
        stars: Option<f64>,
    ) -> DifficultyRow {
        let mut r = DifficultyRow::new(
            format!("{set_key}/{version}.osu"),
            format!("C:/Songs/{set_key}/{version}.osu"),
            format!("C:/Songs/{set_key}"),
        );
        r.set_key = set_key.to_string();
        r.title = title.to_string();
        r.artist = "Artist".to_string();
        r.creator = "Mapper".to_string();
        r.version = version.to_string();
        r.mode = mode;
        r.stars = stars;
        r.bpm = 180.0;
        r.length_seconds = 120.0;
        r
    }

    #[test]
    fn cancelled_publication_cannot_reuse_the_old_same_root_catalog() {
        use super::super::{db::open_readonly_validated, scanner::scan_local_beatmaps_smart};
        let temp = tempfile::tempdir().unwrap();
        let songs = temp.path().join("Songs");
        std::fs::create_dir(&songs).unwrap();
        let root = songs.to_str().unwrap();
        let db = temp.path().join("index.db");
        let write_map = |title| {
            std::fs::write(songs.join("map.osu"), format!(
            "osu file format v14\n[General]\nAudioFilename: loop.mp3\nMode: 0\n[Metadata]\nTitle: {title}\nArtist: Artist\nCreator: Mapper\nVersion: easy\n"
        )).unwrap()
        };
        let scan = |previous: Option<&BeatmapCatalog>| {
            scan_local_beatmaps_smart(
                root,
                Some(&db),
                None,
                HashMap::new,
                || false,
                Some(|| {
                    if let Some(catalog) = previous {
                        catalog.invalidate_reader();
                    }
                }),
                None::<fn(usize)>,
                None::<fn(&[DifficultyRow])>,
            )
        };
        write_map("Before");
        let first = scan(None);
        assert!(first.db_updated);
        let old = BeatmapCatalog::from_rows(root.into(), 1, false, first.rows);
        old.attach_reader(open_readonly_validated(&db, root).unwrap());
        assert!(old.can_reuse(root));
        write_map("After");
        // Cancel between a successful SQLite commit and publication of its rows.
        assert!(scan(Some(&old)).db_updated);
        let next = scan(Some(&old));
        assert!(!next.rows_changed && !next.db_updated);
        assert!(!old.can_reuse(root));
        let fresh = BeatmapCatalog::from_rows(root.into(), 2, false, next.rows);
        assert!(!fresh.can_reuse(root));
        for (catalog, term) in [(&old, "Before"), (&fresh, "After")] {
            let matches = catalog
                .with_reader(|conn| catalog.query_paths(conn, term, -1, 0))
                .unwrap();
            assert_eq!(matches.paths.len(), 1);
            assert!(!matches.used_fts);
        }
        fresh.attach_reader(open_readonly_validated(&db, root).unwrap());
        assert!(fresh.can_reuse(root));
        let matches = fresh
            .with_reader(|conn| fresh.query_paths(conn, "After", -1, 0))
            .unwrap();
        assert_eq!(matches.paths.len(), 1);
        let page = fresh
            .query_page_with_reader("After", -1, 0, SortKey::Title, 0, 10)
            .unwrap();
        assert_eq!(page.used_fts, matches.used_fts);
        assert_eq!(page.total_diffs, 1);
        assert_eq!(page.sets[0].representative().path, matches.paths[0]);
    }

    /// Reproduce with cargo test catalog_scale_query -- --ignored --nocapture.
    #[test]
    #[ignore = "local SQLite and catalog scale benchmark"]
    fn catalog_scale_query() {
        use super::super::db::{open_readonly_validated, sync_database, DbDelta, DbLoadState};
        use std::time::Instant;
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("test.idx");
        let root = "C:/SyntheticSongs";
        let rows: Vec<_> = (0..6000)
            .flat_map(|i| {
                (0..4).map(move |j| {
                    let mut row = make_row(
                        &format!("set{i}"),
                        &format!("Track {i}"),
                        &format!("diff {j}"),
                        if j == 3 { 3 } else { 0 },
                        Some(j as f64),
                    );
                    row.status_code = 4;
                    row.tags = if i % 10 == 0 { "rareword" } else { "regular" }.into();
                    row
                })
            })
            .collect();
        let delta = DbDelta {
            inserted: vec![],
            updated: vec![],
            meta_updated: vec![],
            deleted_ids: vec![],
        };
        assert!(sync_database(&db, root, DbLoadState::Missing, &rows, &delta, || false).unwrap());
        let conn = open_readonly_validated(&db, root).unwrap();
        let started = Instant::now();
        let catalog = BeatmapCatalog::from_rows(root.into(), 7, false, rows);
        eprintln!(
            "build 6000 sets / 24000 difficulties: {:?}",
            started.elapsed()
        );
        for (label, expr, mode, status, groups, n) in [
            ("full", "", -1, 0, 6000, 24000),
            ("broad", "", -1, 4, 6000, 24000),
            ("partial", "", 0, 4, 6000, 18000),
            ("fts", "rareword", -1, 4, 600, 2400),
        ] {
            let start = Instant::now();
            let first = catalog
                .query_page(Some(&conn), expr, mode, status, SortKey::Title, 0, 40)
                .unwrap();
            assert!(first.error.is_empty(), "{}", first.error);
            assert_eq!((first.total_sets, first.total_diffs), (groups, n));
            assert_eq!(first.used_fts, label == "fts");
            let cold = start.elapsed();
            let start = Instant::now();
            let mut seen = std::collections::HashSet::new();
            for offset in (0..groups).step_by(40) {
                let page = catalog
                    .query_page(Some(&conn), expr, mode, status, SortKey::Title, offset, 40)
                    .unwrap();
                assert_eq!(page.sets.len(), 40);
                for set in page.sets {
                    assert!(seen.insert(set.set_key.clone()));
                }
            }
            assert_eq!(seen.len(), groups);
            let pages = start.elapsed();
            let start = Instant::now();
            let dto: Vec<crate::commands::BeatmapSetGroupDto> =
                first.sets.into_iter().map(Into::into).collect();
            let payload = serde_json::to_vec(&dto).unwrap();
            eprintln!("{label}: first {cold:?}, {} warm pages {pages:?}, first page DTO+JSON {:?} ({} bytes)", groups/40, start.elapsed(), payload.len());
        }
    }

    #[test]
    fn natural_order_handles_numeric_runs_and_case() {
        assert_eq!(natural_cmp_folded("track 2", "track 10"), Ordering::Less);
        assert_eq!(natural_cmp_folded("track 02", "track 2"), Ordering::Greater);
        assert_eq!(natural_cmp_folded("alpha", "beta"), Ordering::Less);
    }

    #[test]
    fn filtered_pages_share_the_source_difficulties() {
        let cat = BeatmapCatalog::from_rows(
            "Songs".into(),
            0,
            false,
            vec![
                make_row("a", "A", "one", 0, None),
                make_row("a", "A", "two", 3, None),
                make_row("b", "B", "one", 0, None),
            ],
        );
        let page = cat
            .query_page(None, "", 0, 0, SortKey::Title, 0, 2)
            .unwrap();
        assert!(Arc::ptr_eq(
            &page.sets[0].difficulties[0],
            &cat.all_sets[0].difficulties[0]
        ));
        assert!(Arc::ptr_eq(&page.sets[1], &cat.all_sets[1]));
    }

    #[test]
    fn summary_and_detail_pages_round_trip_fifty_filtered_rows() {
        use crate::commands::{local_difficulty_page, BeatmapSetGroupDto, BeatmapSetSummaryDto};
        use serde_json::to_value;
        let rows = (0..50)
            .map(|i| {
                make_row(
                    "a",
                    "Song",
                    &format!("D{i:02}"),
                    if i == 49 { 3 } else { 0 },
                    Some(i as f64),
                )
            })
            .collect();
        let cat = BeatmapCatalog::from_rows("Songs".into(), 7, false, rows);
        let get = |root: &str, rev, mode, key: &str, offset, limit, path: Option<&str>, best| {
            local_difficulty_page(
                Some(&cat),
                root,
                rev,
                "",
                mode,
                0,
                SortKey::Title,
                key,
                offset,
                limit,
                path,
                best,
            )
        };
        let page = cat
            .query_page(None, "", -1, 0, SortKey::Title, 0, 1)
            .unwrap();
        let full = to_value(BeatmapSetGroupDto::from(page.sets[0].clone())).unwrap();
        let summary = to_value(BeatmapSetSummaryDto::from(page.sets[0].clone())).unwrap();
        let rows = full["difficulties"].as_array().unwrap();
        assert_eq!(rows.len(), 50);
        assert_eq!(summary["difficultyCount"], 50);
        assert!(summary.get("difficulties").is_none());
        assert_eq!(summary["defaultDifficulty"], rows[49]);
        assert_eq!(summary["coverDiff"], full["coverDiff"]);
        assert_eq!(summary["previewStars"].as_array().unwrap().len(), 14);
        assert_eq!(summary["previewVersions"].as_array().unwrap().len(), 14);
        assert_eq!(
            get("Songs", 7, -1, "a", 0, 16, None, false).error,
            "stale_catalog"
        );
        cat.publish_groups("", -1, 0, SortKey::Title, &page.sets)
            .unwrap();
        for (offset, len) in [(0, 16), (16, 16), (32, 16), (48, 2)] {
            let page = get("Songs", 7, -1, "a", offset, 16, None, false);
            assert_eq!(
                (page.total_diffs, page.offset, page.error),
                (50, offset, "")
            );
            assert_eq!(
                to_value(page).unwrap()["difficulties"].as_array().unwrap(),
                &rows[offset..offset + len]
            );
        }
        for (root, rev, mode, key) in [
            ("Other", 7, -1, "a"),
            ("Songs", 8, -1, "a"),
            ("Songs", 7, 0, "a"),
            ("Songs", 7, -1, "other"),
        ] {
            let missing = get(root, rev, mode, key, 0, 16, None, false);
            assert!(missing.difficulties.is_empty());
            assert_eq!(missing.error, "stale_catalog");
        }
        assert_eq!(
            get("Songs", 7, -1, "a", 0, usize::MAX, None, false)
                .difficulties
                .len(),
            32
        );
        assert_eq!(
            get("Songs", 7, -1, "a", 0, 0, None, false)
                .difficulties
                .len(),
            1
        );
        assert!(get("Songs", 7, -1, "a", usize::MAX, 16, None, false)
            .difficulties
            .is_empty());
        assert_eq!(
            get("Songs", 7, -1, "a", 0, 16, rows[37]["path"].as_str(), false).offset,
            32
        );
        assert_eq!(
            get("Songs", 7, -1, "a", 0, 1, None, true).difficulties[0].version,
            "D48"
        );
        let filtered = cat
            .query_page(None, "", 3, 0, SortKey::Title, 0, 1)
            .unwrap();
        cat.publish_groups("", 3, 0, SortKey::Title, &filtered.sets)
            .unwrap();
        let result = get("Songs", 7, 3, "a", 0, 16, None, false);
        assert_eq!(result.total_diffs, 1);
        assert_eq!(result.difficulties[0].version, "D49");
    }

    #[test]
    fn serialized_page_preserves_difficulty_fields_and_cover() {
        let mut cover = make_row("a", "Song", "hard", 3, None);
        cover.background_path = "background.png".into();
        cover.modified_ms = 13;
        let catalog = BeatmapCatalog::from_rows(
            "Songs".into(),
            4,
            false,
            vec![make_row("a", "Song", "easy", 0, Some(2.0)), cover],
        );
        let page = catalog
            .query_page(None, "", -1, 0, SortKey::Title, 0, 1)
            .unwrap();
        let dto: crate::commands::BeatmapSetGroupDto = page.sets[0].clone().into();
        let wire = serde_json::to_value(dto).unwrap();
        assert_eq!(wire["setKey"], "a");
        assert_eq!(wire["representative"], wire["difficulties"][0]);
        assert_eq!(wire["coverDiff"], wire["difficulties"][1]);
        assert_eq!(wire["coverDiff"]["backgroundPath"], "background.png");
        assert_eq!(wire["coverDiff"]["modifiedMs"], 13);
        assert!(wire["coverDiff"]["stars"].is_null());
        assert!(!wire["coverDiff"].as_object().unwrap().contains_key("md5"));
        assert!(!wire["coverDiff"].as_object().unwrap().contains_key("size"));
    }

    #[test]
    fn groups_sorts_and_paginates_deterministically() {
        let rows = vec![
            make_row("s2", "Track 10", "Insane", 0, Some(5.2)),
            make_row("s1", "Track 2", "Hard", 0, Some(3.8)),
            make_row("s1", "Track 2", "Normal", 0, Some(2.1)),
            make_row("s3", "Alpha", "4K", 3, Some(4.5)),
        ];
        let cat = BeatmapCatalog::from_rows("C:/Songs".into(), 1, false, rows);
        assert_eq!(cat.total_sets(), 3);
        assert_eq!(cat.total_diffs(), 4);

        // Title natural sort: Alpha -> Track 2 -> Track 10
        let p1 = cat
            .query_page(None, "", -1, 0, SortKey::Title, 0, 2)
            .unwrap();
        assert_eq!(p1.total_sets, 3);
        assert_eq!(p1.total_diffs, 4);
        assert_eq!(p1.sets.len(), 2);
        assert_eq!(p1.sets[0].set_key, "s3");
        assert_eq!(p1.sets[1].set_key, "s1");
        // Diffs inside s1 sorted by stars ASC: Normal (2.1) -> Hard (3.8)
        assert_eq!(p1.sets[1].difficulties[0].version, "Normal");
        assert_eq!(p1.sets[1].difficulties[1].version, "Hard");

        let p2 = cat
            .query_page(None, "", -1, 0, SortKey::Title, 2, 2)
            .unwrap();
        assert_eq!(p2.sets.len(), 1);
        assert_eq!(p2.sets[0].set_key, "s2");

        // Stars DESC: s2 (5.2) -> s3 (4.5) -> s1 (3.8)
        let ps = cat
            .query_page(None, "", -1, 0, SortKey::Stars, 0, 10)
            .unwrap();
        assert_eq!(ps.sets[0].set_key, "s2");
        assert_eq!(ps.sets[1].set_key, "s3");
        assert_eq!(ps.sets[2].set_key, "s1");

        // In-memory filter fallback (mode=3)
        let pm = cat
            .query_page(None, "stars>=4", 3, 0, SortKey::Title, 0, 10)
            .unwrap();
        assert_eq!(pm.total_sets, 1);
        assert_eq!(pm.total_diffs, 1);
        assert_eq!(pm.sets[0].set_key, "s3");
    }
}
