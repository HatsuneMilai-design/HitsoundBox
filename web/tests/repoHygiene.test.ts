// 仓库卫生（2026-10-08 安全自检 SECURITY_SELF_AUDIT.md C1 / M7 回归）：
// 受控文件里不得出现真实密钥赋值；中继二进制 / 运行时文件不入库；本机密钥文件被 .gitignore 覆盖。

import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const tracked = execSync('git ls-files -z', { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);

/** 只看文本类受控文件（跳过锁文件、二进制、测试夹具里的打桩值；工作区已删、尚未提交删除的文件也跳过）。 */
const textFiles = tracked.filter(
  (f) =>
    /\.(?:[cm]?[jt]sx?|json|toml|ya?ml|md|html|sql|sh|ps1|bat|cmd|env|txt|example)$/i.test(f) &&
    !/package-lock\.json$/.test(f) &&
    existsSync(path.join(ROOT, f)),
);

describe('仓库卫生', () => {
  it('受控文件里没有真实的 OSU_CLIENT_SECRET / RELAY_KEY 赋值（占位符与测试打桩值除外）', () => {
    const offenders: string[] = [];
    const assign = /\b(OSU_CLIENT_SECRET|RELAY_KEY|OSU_RELAY_KEY)\b["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{16,})/g;
    for (const f of textFiles) {
      const text = readFileSync(path.join(ROOT, f), 'utf8');
      for (const m of text.matchAll(assign)) {
        const value = m[2];
        if (/^(?:stub|test|example|placeholder|your|changeme|xxx)/i.test(value)) continue;
        offenders.push(`${f}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  it('中继的二进制与运行时文件不入库（cloudflared.exe / current-url.txt / 日志）', () => {
    const bad = tracked.filter((f) => /^cloud\/relay\/(?:cloudflared\.exe|current-url\.txt|.*\.log)$/.test(f));
    expect(bad).toEqual([]);
  });

  it('本机密钥文件 cloud/relay/relay.env 被 .gitignore 覆盖，并提供 relay.env.example 模板', () => {
    const ignored = execSync('git check-ignore cloud/relay/relay.env || true', { cwd: ROOT, encoding: 'utf8' }).trim();
    expect(ignored).toBe('cloud/relay/relay.env');
    expect(tracked).toContain('cloud/relay/relay.env.example');
  });

  it('构建链不含会把源码路径写进生产包的 inspect 插件（M7）', () => {
    const viteConfig = readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
    expect(viteConfig).not.toMatch(/from ['"]kimi-plugin-inspect-react['"]|inspectAttr\(/);
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })).not.toContain('kimi-plugin-inspect-react');
  });
});
