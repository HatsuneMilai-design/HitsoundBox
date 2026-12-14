"""Report every RustSec finding and gate the Windows x64 build and runtime graph."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


MANIFEST = Path(__file__).resolve().parents[1] / "src-tauri" / "Cargo.toml"
TARGET = "x86_64-pc-windows-msvc"


def windows_packages():
    lines = subprocess.check_output([
        "cargo", "tree", "--locked", "--manifest-path", str(MANIFEST),
        "--target", TARGET, "--features", "tauri/custom-protocol",
        "--edges", "normal,build", "--prefix", "none",
        "--format", "{p}", "--charset", "ascii",
    ], env={**os.environ, "CARGO_CACHE_RUSTC_INFO": "0"}, text=True, encoding="utf-8").splitlines()
    packages = set()
    for line in lines:
        name, version, *_ = line.split()
        if not version.startswith("v"):
            raise ValueError(f"Unexpected cargo tree entry: {line}")
        packages.add((name, version[1:]))
    if not packages:
        raise ValueError("Empty Windows dependency graph")
    return packages


def review(report, packages):
    database = report["database"]
    if database["advisory-count"] < 1 or not database["last-commit"]:
        raise ValueError("Missing RustSec advisory database")
    vulnerabilities = report["vulnerabilities"]
    if vulnerabilities["count"] != len(vulnerabilities["list"]):
        raise ValueError("Incomplete RustSec vulnerability list")
    findings = [("vulnerability", row) for row in vulnerabilities["list"]]
    for kind, rows in report["warnings"].items():
        findings.extend((kind, row) for row in rows)

    print(f"RustSec {database['last-commit']}, {len(packages)} Windows build/runtime packages")
    failures = 0
    for kind, row in findings:
        name, version = row["package"]["name"], row["package"]["version"]
        advisory = row.get("advisory") or {}
        label = advisory.get("id", kind)
        affected = row.get("affected") or {}
        if (name, version) not in packages:
            status = "outside Windows build/runtime graph"
        elif ((affected.get("os") and "windows" not in affected["os"]) or
              (affected.get("arch") and "x86_64" not in affected["arch"])):
            status = "other target in advisory"
        else:
            status = "requires review"
            failures += 1
        print(f"[{status}] {name} {version} ({label}, {kind})")
    print(f"{failures} Windows findings require review.")
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-bin", default="cargo-audit")
    parser.add_argument("--db", help="Local RustSec checkout to refresh")
    args = parser.parse_args()
    packages = windows_packages()
    command = [args.audit_bin, "audit", "--json", "--file", str(MANIFEST.with_name("Cargo.lock"))]
    if args.db:
        command += ["--db", args.db]
    audit = subprocess.run(command, stdout=subprocess.PIPE, text=True, encoding="utf-8")
    if audit.returncode not in (0, 1):
        raise RuntimeError(f"cargo-audit exited {audit.returncode}")
    report = json.loads(audit.stdout)
    if audit.returncode and not report["vulnerabilities"]["list"]:
        raise RuntimeError("cargo-audit failed without returning a vulnerability")
    return int(review(report, packages) > 0)


if __name__ == "__main__":
    sys.exit(main())
