import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const CALVER_U16_RE = /^(?:202\d|20[3-9]\d|2[1-9]\d\d|[3-9]\d{3})\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d*)$/;

function isValidCalverNsis(ver: string): boolean {
  if (!CALVER_U16_RE.test(ver)) return false;
  const [, , patch] = ver.split('.');
  return Number(patch) <= 65535;
}

function readCargoPackageVersion(toml: string): string {
  const lines = toml.split(/\r?\n/);
  let inPackage = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\[/.test(line)) {
      inPackage = /^\[\s*package\s*\]\s*(?:#.*)?$/.test(line);
      continue;
    }
    if (!inPackage) continue;
    const match = /^version\s*=\s*(?:"([^"]+)"|'([^']+)')\s*(?:#.*)?$/.exec(line);
    if (match) return match[1] ?? match[2] ?? '';
  }
  return '';
}

function readCargoLockWorkspaceVersion(lock: string, pkgName: string): string {
  const blocks = lock.split(/\[\[package\]\]\s*/);
  const matches: string[] = [];
  for (const block of blocks) {
    const nameMatch = /^name\s*=\s*"([^"]+)"/m.exec(block);
    if (nameMatch?.[1] !== pkgName) continue;
    if (/^source\s*=/m.test(block)) continue;
    const versionMatch = /^version\s*=\s*"([^"]+)"/m.exec(block);
    if (versionMatch?.[1]) matches.push(versionMatch[1]);
  }
  return matches.length === 1 ? matches[0] : '';
}

describe('desktop version sync guard', () => {
  it('keeps desktop package.json, tauri.conf.json, Cargo.toml, and Cargo.lock strictly synced', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    const tauri = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')) as { version?: string };
    const cargoToml = readFileSync(new URL('../src-tauri/Cargo.toml', import.meta.url), 'utf8');
    const cargoLock = readFileSync(new URL('../src-tauri/Cargo.lock', import.meta.url), 'utf8');

    const versions = {
      'desktop/package.json': pkg.version ?? '',
      'desktop/src-tauri/tauri.conf.json': tauri.version ?? '',
      'desktop/src-tauri/Cargo.toml': readCargoPackageVersion(cargoToml),
      'desktop/src-tauri/Cargo.lock': readCargoLockWorkspaceVersion(cargoLock, 'hitsoundbox-desktop'),
    };

    for (const [file, ver] of Object.entries(versions)) {
      expect(isValidCalverNsis(ver), `${file}: ${ver}`).toBe(true);
    }

    const expected = versions['desktop/package.json'];
    expect(versions).toEqual({
      'desktop/package.json': expected,
      'desktop/src-tauri/tauri.conf.json': expected,
      'desktop/src-tauri/Cargo.toml': expected,
      'desktop/src-tauri/Cargo.lock': expected,
    });
  });

  it('parses [package] strictly and rejects invalid CalVer or registry lock entries', () => {
    expect(readCargoPackageVersion("[package]\n  version = '2026.12.22'\n[package.metadata]\nversion = \"2026.12.21\"\n")).toBe('2026.12.22');
    expect(readCargoPackageVersion("[ package ] # app\nversion = \"2026.12.23\"\n")).toBe('2026.12.23');
    expect(readCargoLockWorkspaceVersion('[[package]]\nname = "hitsoundbox-desktop"\nversion = "1.0.0"\nsource = "registry+https://example.com"\n[[package]]\nname = "hitsoundbox-desktop"\nversion = "2026.12.21"\n', 'hitsoundbox-desktop')).toBe('2026.12.21');
    expect(isValidCalverNsis('02026.12.21')).toBe(false);
    expect(isValidCalverNsis('2026.13.0')).toBe(false);
    expect(isValidCalverNsis('2026.0.0')).toBe(false);
    expect(isValidCalverNsis('2026.12.65536')).toBe(false);
  });
});
