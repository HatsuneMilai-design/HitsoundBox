"""Private D1/R2 snapshots. No source writes, deletion or public URLs."""
import hashlib
import json
import os
import sqlite3
import subprocess
import tempfile
import time
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "osl-sounds"
VAULT = "osl-private-backups"
PREFIXES = ("sounds/", "extra/", "community/", "shared-sounds/", "data/")
HEADERS = ("ContentType", "ContentEncoding", "ContentDisposition", "ContentLanguage", "CacheControl", "Metadata")


def client(role):
    import boto3
    from botocore.config import Config
    return boto3.client("s3", region_name="auto",
        endpoint_url=f"https://{os.environ['CLOUDFLARE_ACCOUNT_ID']}.r2.cloudflarestorage.com",
        aws_access_key_id=os.environ[role + "_KEY_ID"], aws_secret_access_key=os.environ[role + "_SECRET"],
        config=Config(signature_version="s3v4", request_checksum_calculation="when_required",
                      response_checksum_validation="when_required", retries={"max_attempts": 4}))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode()


def export_db(folder):
    # D1 FTS shadow tables are derived, never dump or modify them directly.
    def wrangler(*args):
        return subprocess.run(["node", "wrangler-run.cjs", "d1", *args], cwd=ROOT,
                              stdout=subprocess.PIPE, check=True, timeout=900).stdout
    result = json.loads(wrangler("execute", "osl-db", "--remote", "--json",
                                 "--command", "PRAGMA table_list"))
    tables = {r["name"] for r in result[0]["results"] if r["type"] == "table"
              and r["schema"] == "main" and not r["name"].startswith(("sqlite_", "_cf_"))}
    if not {"users", "library_files", "libraries"} <= tables:
        raise ValueError("Missing required D1 tables")
    output = folder / "backup.sql"
    args = [part for name in sorted(tables) for part in ("--table", name)]
    wrangler("export", "osl-db", "--remote", "--output", str(output), "--skip-confirmation", *args)
    # Wrangler's table filter may omit triggers and indexes. Recreate missing
    # schema objects after the data load, before testing the recovered database.
    schema = json.loads(wrangler("execute", "osl-db", "--remote", "--json", "--command",
        "SELECT name,sql FROM sqlite_schema WHERE type IN ('index','trigger','view') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'"))
    sql = output.read_bytes()
    rebuild = (ROOT / "migrations/0031_sound_search_trigrams.sql").read_bytes()
    with closing(sqlite3.connect(folder / "check.sqlite")) as db:
        db.executescript(sql.decode())
        db.executescript(rebuild.decode())
        names = {r[0] for r in db.execute("SELECT name FROM sqlite_schema")}
        extra = "\n".join(r["sql"].rstrip(";")+";" for r in schema[0]["results"]
                          if r["name"] not in names and not r["name"].startswith("_cf_"))
        sql += b"\n" + rebuild + b"\n" + extra.encode()
        db.executescript(extra)
        actual = {r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        if not tables <= actual or db.execute("PRAGMA integrity_check").fetchone() != ("ok",):
            raise ValueError("D1 restore check failed")
    return sql, result[0].get("meta", {}).get("size_after")


def inventory(store, bucket):
    for page in store.get_paginator("list_objects_v2").paginate(Bucket=bucket):
        yield from page.get("Contents", [])


def read(store, key):
    return store.get_object(Bucket=VAULT, Key=key)["Body"].read()


def copy_object(source, vault, item):
    key = item["Key"]
    result = source.get_object(Bucket=SOURCE, Key=key, IfMatch=item["ETag"])
    # Spool large archives to disk. Raw pointer objects need their metadata.
    with tempfile.SpooledTemporaryFile(max_size=4*1024*1024) as file:
        sha = hashlib.sha256()
        for block in result["Body"].iter_chunks(1024*1024):
            file.write(block)
            sha.update(block)
        if file.tell() != item["Size"]:
            raise ValueError("Truncated source")
        hash_hex = sha.hexdigest()
        if key.startswith("shared-sounds/sha256/") and key.split("/")[-1] != hash_hex:
            raise ValueError("Shared audio hash mismatch")
        file.seek(0)
        target = "objects/" + hash_hex
        vault.upload_fileobj(file, VAULT, target)
        if vault.head_object(Bucket=VAULT, Key=target)["ContentLength"] != item["Size"]:
            raise ValueError("Archive length mismatch")
    return {"sha256": hash_hex, "headers": {h:result[h] for h in HEADERS if h in result}}


def snapshot(source, vault, sql, now, db_bytes=None):
    prefix = "snapshots/" + datetime.fromtimestamp(now, timezone.utc).strftime("%Y-%m-%d/") + uuid.uuid4().hex
    vault.put_object(Bucket=VAULT, Key=prefix+"/database.sql", Body=sql)
    previous = {}
    try:
        latest = json.loads(read(vault, "reports/latest.json"))
    except vault.exceptions.NoSuchKey:
        latest = None
    if latest:
        raw = read(vault, latest["manifest"])
        if digest(raw) != latest["sha256"]:
            raise ValueError("Previous manifest corrupt")
        previous = json.loads(raw)["files"]
    existing = {obj["Key"]:obj["Size"] for obj in inventory(vault, VAULT)}
    files = {}
    copied = total = 0
    for item in inventory(source, SOURCE):
        key = item["Key"]
        total += item["Size"]
        if not key.startswith(PREFIXES):
            continue
        identity = [item["ETag"], item["Size"], item["LastModified"].isoformat()]
        old = previous.get(key)
        if old and old["identity"] == identity and existing.get("objects/"+old["sha256"]) == item["Size"]:
            files[key] = old
        else:
            files[key] = dict(copy_object(source, vault, item), identity=identity)
            copied += 1
    if not any(k.startswith(("sounds/", "community/", "extra/")) for k in files):
        raise ValueError("Empty source inventory")
    # Rotate the readback sample even if all files were reused.
    chosen = list(files.values())[int(now // 86400) % len(files)]["sha256"]
    check = hashlib.sha256()
    for block in vault.get_object(Bucket=VAULT, Key="objects/"+chosen)["Body"].iter_chunks(1024*1024):
        check.update(block)
    if check.hexdigest() != chosen:
        raise ValueError("Archive object readback failed")
    for entry in files.values():
        meta = entry["headers"].get("Metadata", {})
        if meta.get("osl-shared-sound") == "v1":
            content = files.get("shared-sounds/sha256/"+meta["osl-sha256"])
            if not content or content["identity"][1] != int(meta["osl-size"]):
                raise ValueError("Unresolved shared sound reference")
    manifest = encode({"version":1, "database":prefix+"/database.sql", "sqlSha256":digest(sql), "files":files})
    key = prefix+"/manifest.json"
    vault.put_object(Bucket=VAULT, Key=key, Body=manifest)
    if digest(read(vault,key)) != digest(manifest) or digest(read(vault,prefix+"/database.sql")) != digest(sql):
        raise ValueError("Snapshot readback failed")
    warnings = []
    if latest and total > latest["bytes"] * 1.25:
        warnings.append("源桶容量较上次增长超过 25%")
    vault_size = sum(o["Size"] for o in inventory(vault, VAULT))
    budget = int(os.environ.get("R2_BUDGET_BYTES") or 0)
    if budget and total + vault_size >= budget * .8:
        warnings.append("两个桶合计已达存储预算的 80%")
    db_budget = int(os.environ.get("D1_BUDGET_BYTES") or 0)
    if db_budget and not db_bytes:
        warnings.append("未取得 D1 容量")
    elif db_budget and db_bytes >= db_budget * .8:
        warnings.append("D1 已达容量预算的 80%")
    report = {"at":int(now*1000), "manifest":key, "sha256":digest(manifest), "objects":len(files),
              "copied":copied, "bytes":total, "vaultBytes":vault_size, "dbBytes":db_bytes, "warnings":warnings}
    vault.put_object(Bucket=VAULT, Key="reports/latest.json", Body=encode(report))
    return report


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        sql, size = export_db(Path(tmp))
        report = snapshot(client("SOURCE"), client("VAULT"), sql, time.time(), size)
        print("Archived", report["objects"], "objects,", report["copied"], "changed")
        if report["warnings"]:
            raise SystemExit(" / ".join(report["warnings"]))
