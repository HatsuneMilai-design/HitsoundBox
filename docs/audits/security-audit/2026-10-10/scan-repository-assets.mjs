import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const reportDir = path.join(root, 'security-audit/2026-10-10');
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const texts = tracked.filter(p => /\.(?:[cm]?[jt]sx?|json|toml|ya?ml|md|html|sql|sh|ps1|bat|cmd|env|txt|example)$/i.test(p) && !/package-lock\.json$/.test(p) && existsSync(path.join(root, p)));
const findings = [];
const named = /\b(OSU_CLIENT_SECRET|OSU_RELAY_KEY|RELAY_KEY|CLOUDFLARE_API_TOKEN|CF_API_TOKEN|GITHUB_TOKEN|GH_TOKEN|API_KEY|SECRET_KEY|CLIENT_SECRET|client_secret)\b["']?\s*[:=]\s*["']([A-Za-z0-9_./+\-]{16,})["']/g;
const signatures = /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-(?:proj-)?[A-Za-z0-9_-]{32,}|AKIA[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/g;
for (const p of texts) {
  const lines = readFileSync(path.join(root, p), 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const m of lines[i].matchAll(named)) {
      if (/^(?:stub|test|example|placeholder|your|changeme|xxx)/i.test(m[2])) continue;
      findings.push({ file: p, line: i + 1, kind: 'named-secret-literal', key: m[1], valueLength: m[2].length });
    }
    for (const m of lines[i].matchAll(signatures)) findings.push({ file: p, line: i + 1, kind: 'token-or-private-key-signature', valueLength: m[0].length });
  }
}
const dist = path.join(root, 'dist');
const assets = [];
function walk(dir, relative = '') {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    const rel = relative ? relative + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walk(p, rel);
    else assets.push({ path: rel, bytes: statSync(p).size });
  }
}
walk(dist);
const suspiciousAssets = assets.filter(a => /(?:^|\/)(?:\.git|\.env[^/]*|\.dev\.vars[^/]*|tmp-phase9|[^/]+-probe\.html)(?:$|\/)|\.(?:map|osz|osu|sqlite|db|log|pem|key|ps1|bat)$/i.test(a.path));
const bundleFindings = [];
const bundlePatterns = [
  ['source-path-instrumentation', /code-path/],
  ['absolute-source-path', /(?:F:[\\/]KimiData|C:[\\/]Users[\\/]<user>)/],
  ['secret-name', /OSU_CLIENT_SECRET|OSU_RELAY_KEY|RELAY_KEY|CLOUDFLARE_API_TOKEN/],
  ['sourcemap-directive', /sourceMappingURL\s*=/],
];
for (const a of assets.filter(a => /\.(?:js|html|json)$/i.test(a.path))) {
  const text = readFileSync(path.join(dist, a.path), 'utf8');
  for (const [kind, pattern] of bundlePatterns) if (pattern.test(text)) bundleFindings.push({ file: a.path, kind });
}
const result = {
  timestamp: new Date().toISOString(),
  trackedFileCount: tracked.length,
  inspectedTextFiles: texts.length,
  secretLiteralCandidates: findings,
  scope: 'Current tracked working tree and existing dist directory only; no git history or ignored local secret files read.',
  distAssetCount: assets.length,
  suspiciousAssets,
  bundleFindings,
  distAssets: assets,
};
writeFileSync(path.join(reportDir, 'repository-assets-scan.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ ...result, distAssets: undefined }, null, 2));
