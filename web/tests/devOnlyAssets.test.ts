import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { isDevOnlyPublicPath, removeDevOnlyAssets } from '../scripts/devOnlyAssets';

describe('isDevOnlyPublicPath', () => {
  it('tmp-phase9 目录及其下全部文件 = 开发专用', () => {
    expect(isDevOnlyPublicPath('tmp-phase9')).toBe(true);
    expect(isDevOnlyPublicPath('tmp-phase9/MIMI - Slowly Night.osz')).toBe(true);
    expect(isDevOnlyPublicPath('tmp-phase9/audio-probe.html')).toBe(true);
  });

  it('根目录 *-probe.html 诊断页 = 开发专用', () => {
    for (const f of ['audio-probe.html', 'align-probe.html', 'onset-probe.html', 'env-probe.html', 'stretch-probe.html']) {
      expect(isDevOnlyPublicPath(f)).toBe(true);
    }
  });

  it('站点正式资源不排除', () => {
    for (const f of [
      'index.html',
      'official-library-badge.svg',
      'fonts/combo/ComboNumerals-Bold.bin',
      'samples/official/v2/soft/sliderwhistle.wav',
      'assets/EditorView-abc.js',
      'probe.html',
      'fonts/x-probe.html',
    ]) {
      expect(isDevOnlyPublicPath(f)).toBe(false);
    }
  });

  it('Windows 反斜杠路径同样识别', () => {
    expect(isDevOnlyPublicPath('tmp-phase9\\lame-test.mp3')).toBe(true);
  });
});

describe('removeDevOnlyAssets', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('从构建产物删掉开发专用文件，保留正式资源，返回删除清单', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'osl-dist-'));
    const touch = (rel: string) => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), 'x');
    };
    touch('index.html');
    touch('official-library-badge.svg');
    touch('fonts/combo/ComboNumerals-Bold.bin');
    touch('audio-probe.html');
    touch('stretch-probe.html');
    touch('tmp-phase9/MIMI - Slowly Night.osz');
    touch('tmp-phase9/perf-harness.html');

    const removed = removeDevOnlyAssets(dir);

    expect(removed.sort()).toEqual(['audio-probe.html', 'stretch-probe.html', 'tmp-phase9']);
    expect(existsSync(path.join(dir, 'tmp-phase9'))).toBe(false);
    expect(existsSync(path.join(dir, 'audio-probe.html'))).toBe(false);
    expect(existsSync(path.join(dir, 'index.html'))).toBe(true);
    expect(existsSync(path.join(dir, 'official-library-badge.svg'))).toBe(true);
    expect(existsSync(path.join(dir, 'fonts/combo/ComboNumerals-Bold.bin'))).toBe(true);
  });

  it('产物目录不存在 / 无开发文件 → 空清单不报错（幂等）', () => {
    expect(removeDevOnlyAssets(path.join(tmpdir(), 'osl-no-such-dist-' + Date.now()))).toEqual([]);
    dir = mkdtempSync(path.join(tmpdir(), 'osl-dist-'));
    writeFileSync(path.join(dir, 'index.html'), 'x');
    expect(removeDevOnlyAssets(dir)).toEqual([]);
    expect(removeDevOnlyAssets(dir)).toEqual([]);
  });
});
