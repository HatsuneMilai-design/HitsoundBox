"""Isolated CLI regression. Only synthetic SQLite files under a temporary directory are written."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest


class Auditor(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "test.sqlite"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript("""
          CREATE TABLE libraries(id INTEGER, version TEXT,active_prefix TEXT,sound_storage TEXT,is_system INTEGER DEFAULT 0);
          CREATE TABLE library_revisions(id TEXT,library_id INTEGER,version TEXT,prefix TEXT,file_count INTEGER,total_size INTEGER,state TEXT DEFAULT 'approved');
          CREATE TABLE library_revision_files(revision_id TEXT,path TEXT,size INTEGER);
          CREATE TABLE library_versions(library_id INTEGER,version TEXT,file_changes TEXT,revision_id TEXT,review_status TEXT);
          INSERT INTO libraries(id,version,active_prefix,sound_storage) VALUES(1,'1.0',NULL,'');
        """)

    def scan(self, code):
        script = Path(__file__).with_name("audit-legacy-snapshots.py")
        p = subprocess.run([sys.executable, "-B", script, self.path], capture_output=True, text=True, check=False)
        self.assertEqual(p.returncode, code, p.stdout + p.stderr)
        self.assertNotIn("private-name", p.stdout + p.stderr)
        return json.loads(p.stdout)

    def test_absent(self):
        self.assertEqual(self.scan(0)["totals"]["legacy_snapshots"], 0)

    def test_unsupported_schema_is_inconclusive(self):
        self.db.execute("DROP TABLE library_revisions")
        self.assertEqual(self.scan(2)["databases"], {"no_revision_schema": 1})

    def test_original_version_row_without_revision_is_reported(self):
        self.db.execute("""INSERT INTO library_versions VALUES(1,'1.0',?,NULL,'approved')""",
                        (json.dumps([{"path":"private-name.wav","size":17}]),))
        self.db.commit()
        totals = self.scan(0)["totals"]
        self.assertEqual((totals["version_listings_requiring_r2"], totals["version_listing_bytes"]), (1,17))
        self.db.execute("UPDATE library_versions SET file_changes='{}'")
        self.db.commit()
        self.assertEqual(self.scan(1)["totals"]["version_listings_missing_or_ambiguous"], 1)

    def test_count_and_size_discrepancies_and_unknown(self):
        for listed, total, size, bad, unknown in [(2,5,5,1,0),(0,5,5,1,0),(1,4,5,1,0),(1,0,0,0,1),(1,5,5,0,0)]:
            with self.subTest(listed=listed,total=total,size=size):
                self.db.execute("DELETE FROM library_revisions")
                self.db.execute("DELETE FROM library_revision_files")
                self.db.execute("INSERT INTO library_revisions VALUES('r',1,'1.0','community/1/',?,?,'approved')",(listed,total))
                self.db.execute("INSERT INTO library_revision_files VALUES('r','private-name.wav',?)",(size,))
                self.db.commit()
                totals = self.scan(1 if bad or unknown else 0)["totals"]
                self.assertEqual(totals["incomplete"], bad)
                self.assertEqual(totals["unknown_size_entries"], unknown)

    def test_active_wal_skipped_without_touching(self):
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("INSERT INTO library_revisions VALUES('r',1,'1.0','community/1/',1,5,'approved')")
        self.db.commit()
        before = {p.name:p.read_bytes() for p in self.path.parent.iterdir()}
        self.assertEqual(self.scan(2)["databases"], {"skipped_active_journal":1})
        self.assertEqual(before,{p.name:p.read_bytes() for p in self.path.parent.iterdir()})


if __name__ == "__main__":
    unittest.main()
