import io
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from ops_archive import SOURCE, VAULT, digest, export_db, snapshot


class Store:
    class exceptions:
        class NoSuchKey(Exception):
            pass

    def __init__(self):
        self.data = {}
        self.meta = {}

    def get_paginator(self, name):
        return self

    def paginate(self, Bucket):
        for k,v in self.data.items():
            yield {"Contents":[{"Key":k,"Size":len(v),"ETag":digest(v),
                                "LastModified":datetime(2026,1,1,tzinfo=timezone.utc)}]}

    def get_object(self, Bucket, Key, **kwargs):
        if Key not in self.data:
            raise self.exceptions.NoSuchKey()
        body = io.BytesIO(self.data[Key])
        body.iter_chunks = lambda n: [body.read()]
        return {"Body":body, "Metadata":self.meta.get(Key,{})}

    def put_object(self, Bucket, Key, Body):
        assert Bucket == VAULT and Bucket != SOURCE
        self.data[Key] = Body

    def head_object(self, Bucket, Key):
        return {"ContentLength":len(self.data[Key])}

    def upload_fileobj(self, file, bucket, key):
        self.put_object(bucket,key,file.read())


class Archive(unittest.TestCase):
    def setUp(self):
        self.source, self.vault = Store(), Store()
        self.content = "shared-sounds/sha256/"+digest(b"abc")
        self.source.data = {"sounds/a.wav":b"ref",self.content:b"abc","tmp/a":b"x"}
        self.source.meta["sounds/a.wav"] = {"osl-shared-sound":"v1","osl-sha256":digest(b"abc"),"osl-size":"3"}

    def run_copy(self):
        return snapshot(self.source,self.vault,b"sql",1700000000)

    def test_incremental(self):
        first = self.run_copy()
        self.assertEqual(first["copied"],2)
        self.assertEqual(self.run_copy()["copied"],0)
        self.source.data["sounds/a.wav"] = b"new"
        self.assertEqual(self.run_copy()["copied"],1)
        old = json.loads(self.vault.data[first["manifest"]])["files"]
        self.assertNotIn("tmp/a",old)
        self.assertEqual(old["sounds/a.wav"]["headers"]["Metadata"], self.source.meta["sounds/a.wav"])
        self.assertEqual(self.vault.data["objects/"+old["sounds/a.wav"]["sha256"]],b"ref")

    def test_broken_reference(self):
        self.run_copy()
        latest = self.vault.data["reports/latest.json"]
        del self.source.data[self.content]
        with self.assertRaises(ValueError):
            self.run_copy()
        self.assertEqual(latest,self.vault.data["reports/latest.json"])

    def test_wrong_audio_hash(self):
        self.source.data[self.content] = b"bad"
        with self.assertRaises(ValueError):
            self.run_copy()
        self.assertNotIn("reports/latest.json",self.vault.data)

    def test_corrupt_manifest(self):
        self.vault.data[self.run_copy()["manifest"]] = b"bad"
        with self.assertRaises(ValueError):
            self.run_copy()

    def test_restore(self):
        from types import SimpleNamespace
        def run(cmd, **kwargs):
            if "export" in cmd:
                Path(cmd[cmd.index("--output")+1]).write_text("""
                    CREATE TABLE users(id INTEGER);
                    CREATE TABLE libraries(id INTEGER);
                    CREATE TABLE library_files(id INTEGER PRIMARY KEY, filename TEXT, path TEXT);
                    CREATE TABLE file_tags(id INTEGER PRIMARY KEY, tag TEXT);
                    INSERT INTO library_files VALUES(1,'click.wav','click.wav');
                """)
                return SimpleNamespace(stdout=b"")
            if cmd[-1] == "PRAGMA table_list":
                rows = [dict(name=n,type="table",schema="main") for n in ("users","libraries","library_files","file_tags")]
            else:
                rows = [dict(name="user_index",sql="CREATE INDEX user_index ON users(id)")]
            return SimpleNamespace(stdout=json.dumps([{"results":rows}]))
        with tempfile.TemporaryDirectory() as d, patch("ops_archive.subprocess.run",run):
            sql, _ = export_db(Path(d))
            db = sqlite3.connect(":memory:")
            db.executescript(sql.decode())
            self.assertEqual(db.execute("SELECT count(*) FROM sound_file_search WHERE sound_file_search MATCH 'click'").fetchone(),(1,))
            self.assertTrue(db.execute("SELECT name FROM sqlite_schema WHERE name='user_index'").fetchone())
            db.close()


if __name__ == "__main__":
    unittest.main()
