"""Aggregate-only audit of a local, checkpointed D1 SQLite copy. No network or writes.

Run with python -B audit-legacy-snapshots.py DB.sqlite [DB.sqlite ...].
Never pass a live database. Nonempty WAL/rollback journals are skipped, never checkpointed.
Also checks approved versions predating library_revisions for the original path/size array in file_changes.
Exit 0 for a completed database metadata check, 1 for missing/ambiguous declarations, mismatches or unknown sizes,
and 2 for skipped/unreadable inputs. Published listings still need comparison against their version's R2 objects.
"""
import argparse
import json
from pathlib import Path
import sqlite3
from contextlib import closing


def audit_version_listings(db):
    rows = db.execute("""SELECT v.file_changes,v.revision_id,
        (SELECT COUNT(*) FROM library_versions x WHERE x.library_id=v.library_id AND x.version=v.version)
        FROM library_versions v JOIN libraries l ON l.id=v.library_id
        WHERE v.review_status='approved' AND coalesce(l.is_system,0)=0 AND NOT EXISTS(
          SELECT 1 FROM library_revisions r WHERE r.library_id=v.library_id AND r.version=v.version AND r.state='approved')""")
    totals = dict(version_listings_requiring_r2=0, version_listings_missing_or_ambiguous=0,
                  version_listing_files=0, version_listing_bytes=0)
    for serialized, revision_id, version_rows in rows:
        try:
            entries = json.loads(serialized)
        except (TypeError, ValueError):
            entries = None
        if (revision_id is not None or version_rows != 1 or not isinstance(entries, list) or not entries
                or any(not isinstance(e, dict) or not isinstance(e.get("path"), str) or not e["path"]
                       or type(e.get("size")) is not int or e["size"] <= 0 for e in entries)
                or len({e["path"] for e in entries}) != len(entries)):
            totals["version_listings_missing_or_ambiguous"] += 1
        else:
            totals["version_listings_requiring_r2"] += 1
            totals["version_listing_files"] += len(entries)
            totals["version_listing_bytes"] += sum(e["size"] for e in entries)
    return totals


def audit(path):
    path = path.resolve(strict=True)
    if not path.is_file():
        raise ValueError("not a file")

    def fingerprint():
        main = path.stat()
        return (main.st_size, main.st_mtime_ns, *(p.stat().st_size if p.exists() else 0
                for p in (Path(str(path) + "-wal"), Path(str(path) + "-journal"))))

    before = fingerprint()
    if any(before[2:]):
        return {"status": "skipped_active_journal"}
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA temp_store=MEMORY")
        required = {"library_revisions", "library_revision_files", "libraries", "library_versions"}
        found = {r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('library_revisions','library_revision_files','libraries','library_versions')")}
        if required != found:
            result = {"status": "no_revision_schema"}
        else:
            sql = """WITH snapshot AS (
                SELECT r.id,r.file_count,r.total_size,l.id IS NOT NULL AND l.version=r.version
                    AND coalesce(l.active_prefix,'')='' AND r.prefix=CASE WHEN l.sound_storage='sounds'
                    THEN 'sounds/' ELSE 'community/' || l.id || '/' END AS current_root,
                  count(f.path) AS files,coalesce(sum(f.size),0) AS bytes,
                  max(CASE WHEN f.size<0 OR (f.path IS NOT NULL AND f.size IS NULL) THEN 1 ELSE 0 END) AS invalid_size,
                  sum(CASE WHEN f.size=0 THEN 1 ELSE 0 END) AS unknown
                FROM library_revisions r LEFT JOIN libraries l ON l.id=r.library_id
                LEFT JOIN library_revision_files f ON f.revision_id=r.id
                WHERE r.prefix IN ('sounds/','community/' || r.library_id || '/') GROUP BY r.id
              ), checked AS (SELECT *,files=0 OR files!=file_count OR bytes!=total_size OR invalid_size=1 AS damaged FROM snapshot)
              SELECT count(*),coalesce(sum(damaged),0),coalesce(sum(damaged AND current_root),0),coalesce(sum(unknown),0) FROM checked"""
            total, incomplete, still_live, unknown = db.execute(sql).fetchone()
            result = {"status": "checked", "legacy_snapshots": total, "incomplete": incomplete,
                      "incomplete_still_current": still_live, "unknown_size_entries": unknown,
                      **audit_version_listings(db)}
    return result if before == fingerprint() else {"status": "skipped_changed"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", nargs="+", type=Path)
    grouped = {}
    totals = {}
    for path in parser.parse_args().database:
        try:
            result = audit(path)
        except (sqlite3.Error, OSError, ValueError):
            result = {"status": "unreadable_or_unsupported"}
        status = result.pop("status")
        grouped[status] = grouped.get(status, 0) + 1
        for name, value in result.items():
            totals[name] = totals.get(name, 0) + value
    print(json.dumps({"databases": grouped, "totals": totals}, sort_keys=True))
    if any(s != "checked" for s in grouped):
        raise SystemExit(2)
    if totals.get("incomplete", 0) or totals.get("unknown_size_entries", 0) or totals.get("version_listings_missing_or_ambiguous", 0):
        raise SystemExit(1)
