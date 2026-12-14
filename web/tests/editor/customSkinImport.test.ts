import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { importSkin, parseSkinIni, skinImageSize } from '@/editor/skin/skinImport';
import { LATEST_LEGACY_SKIN_VERSION, SKIN_LIMITS } from '@/editor/skin/types';

function png(width = 1, height = 1): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47); view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(8, 13); view.setUint32(12, 0x49484452);
  view.setUint32(16, width); view.setUint32(20, height);
  return bytes;
}

function archive(entries: Record<string, Uint8Array>, filename = 'Test.osk'): File {
  return new File([new Uint8Array(zipSync(entries))], filename);
}

describe('custom skin import', () => {
  it('distinguishes a present legacy configuration from no configuration stream', async () => {
    expect(parseSkinIni('').config.legacyVersion).toBe(1);
    expect(parseSkinIni('[Fonts]\nHitCircleOverlap: 3').config.legacyVersion).toBe(1);
    expect(parseSkinIni(null).config.legacyVersion).toBe(LATEST_LEGACY_SKIN_VERSION);
    const noIni = await importSkin(archive({ 'Wrapper/reversearrow.png': png() }));
    const emptyIni = await importSkin(archive({ 'Wrapper/skin.ini': strToU8(''), 'Wrapper/reversearrow.png': png() }));
    expect(noIni.config.legacyVersion).toBe(2.7);
    expect(emptyIni.config.legacyVersion).toBe(1);
  });

  it.each([['0', 0], ['1.0', 1], ['.5', .5], ['1.', 1], ['1.1', 1.1], ['2.7', 2.7], ['latest', 2.7]] as const)(
    'retains General Version %s as the effective legacy version', (value, expected) => {
      const parsed = parseSkinIni(`[General]\nVersion: ${value}\n[Fonts]\nVersion: 0`);
      expect(parsed.config.legacyVersion).toBe(expected);
      expect(parsed.warnings).toEqual([]);
    },
  );

  it.each(['-1', '+1', '1e3', '0x1', 'NaN', 'Infinity', '', 'Latest'])('keeps the legacy decoder default for invalid Version %s', value => {
    const parsed = parseSkinIni(`[General]\nVersion: ${value}`);
    expect(parsed.config.legacyVersion).toBe(1);
    expect(parsed.warnings).toEqual(['皮肤版本无效，已使用 1.0 兼容模式']);
  });

  it('imports a case-insensitive single-folder skin with @2x preference and custom digit path', async () => {
    const skin = await importSkin(archive({
      'My Skin/Skin.ini': strToU8('[General]\nName: My skin\nAuthor: A\nHitCircleOverlayAboveNumber: 0\nAllowSliderBallTint: 1\n[Fonts]\nHitCirclePrefix: Digits/My\nHitCircleOverlap: 4\n[Colours]\nCombo1: 10,20,30\nSliderBorder: 1,2,3\nSliderTrackOverride: 4,5,6'),
      'My Skin/HitCircle.PNG': png(128, 128),
      'My Skin/HITCIRCLE@2x.PNG': png(256, 256),
      'My Skin/Digits/My-0.png': png(),
      'My Skin/normal-hitnormal.wav': new Uint8Array([1]),
      'My Skin/menu-background.png': png(),
    }));
    expect(skin).toMatchObject({ name: 'My skin', author: 'A', config: { hitCirclePrefix: 'digits/my', hitCircleOverlap: 4, overlayAboveNumber: false, sliderBallTint: true, comboColours: [[10, 20, 30]], sliderBorder: [1, 2, 3], sliderTrackOverride: [4, 5, 6] } });
    expect(Object.keys(skin.files).sort()).toEqual(['digits/my-0.png', 'hitcircle@2x.png', 'normal-hitnormal.wav']);
    expect(skin.files['hitcircle@2x.png'].type).toBe('image/png');
    expect(skin.warnings.join(' ')).toContain('HUD');
  });

  it('supports image-only and sound-only packs, without requiring skin.ini', async () => {
    expect(Object.keys((await importSkin(archive({ 'Wrapper/hitcircle.png': png() }))).files)).toEqual(['hitcircle.png']);
    const sounds = await importSkin(archive({ 'soft-hitclap.ogg': new Uint8Array([1]), 'spinnerspin.mp3': new Uint8Array([2]) }, 'Audio.ZIP'));
    expect(sounds.name).toBe('Audio');
    expect(sounds.files['soft-hitclap.ogg'].type).toBe('audio/ogg');
  });

  it('retains a static sliderball frame and reports skipped animation and nonstandard resources', async () => {
    const skin = await importSkin(archive({
      'skin.ini': strToU8('[Mania]\nKeys: 4'), 'sliderb-0.png': png(), 'sliderb-1.png': png(), 'mania-note1.png': png(),
    }));
    expect(Object.keys(skin.files)).toEqual(['sliderb-0.png']);
    expect(skin.warnings.join(' ')).toContain('动画帧');
    expect(skin.warnings.join(' ')).toContain('其他游戏模式');
  });

  it('rejects an unsupported archive and packs with no supported resources', async () => {
    await expect(importSkin(archive({ 'hitcircle.png': png() }, 'map.osz'))).rejects.toThrow('.osk');
    await expect(importSkin(archive({ 'menu-background.png': png(), 'readme.txt': strToU8('abc') }))).rejects.toThrow('没有可用');
    await expect(importSkin(new File([new Uint8Array([1, 2, 3])], 'broken.osk'))).rejects.toThrow('目录损坏');
  });

  it('rejects traversal, case collisions and ambiguous multi-skin packs', async () => {
    await expect(importSkin(archive({ '../hitcircle.png': png() }))).rejects.toThrow('不安全');
    await expect(importSkin(archive({ 'Hitcircle.png': png(), 'hitcircle.PNG': png() }))).rejects.toThrow('冲突');
    await expect(importSkin(archive({ 'a/skin.ini': strToU8(''), 'b/skin.ini': strToU8(''), 'a/hitcircle.png': png() }))).rejects.toThrow('多个皮肤');
  });

  it('rejects forged output sizes, corrupted CRC, oversize entries and excessive counts before decoding', async () => {
    const original = new Uint8Array(zipSync({ 'hitcircle.png': png() }, { level: 0 }));
    const central = original.findIndex((value, index) => value === 0x50 && original[index + 1] === 0x4b && original[index + 2] === 1 && original[index + 3] === 2);
    const forged = original.slice();
    new DataView(forged.buffer).setUint32(central + 24, 1, true);
    await expect(importSkin(new File([forged], 'bad.osk'))).rejects.toThrow('真实解压');
    const crc = original.slice();
    new DataView(crc.buffer).setUint32(central + 16, 0, true);
    await expect(importSkin(new File([crc], 'bad.osk'))).rejects.toThrow('已损坏');
    const big = original.slice();
    new DataView(big.buffer).setUint32(central + 24, SKIN_LIMITS.maxFileBytes + 1, true);
    await expect(importSkin(new File([big], 'bad.osk'))).rejects.toThrow('16 MiB');
    const many = original.slice();
    new DataView(many.buffer).setUint16(many.length - 22 + 10, 5001, true);
    await expect(importSkin(new File([many], 'bad.osk'))).rejects.toThrow('5000');
  });

  it('inspects dimensions before Image decoding and bounds total pixels', async () => {
    await expect(importSkin(archive({ 'hitcircle.png': png(65535, 65535) }))).rejects.toThrow('4096px');
    await expect(importSkin(archive({ 'hitcircle.png': png(4096, 4096), 'approachcircle.png': png(4096, 4096), 'reversearrow.png': png() }))).rejects.toThrow('总像素');
    await expect(importSkin(archive({ 'hitcircle.png': new Uint8Array([1, 2]) }))).rejects.toThrow('格式损坏');
  });

  it('ignores unsupported large resources instead of inflating them', async () => {
    const bytes = new Uint8Array(zipSync({ 'hitcircle.png': png(), 'menu-background.png': new Uint8Array([0]) }));
    const view = new DataView(bytes.buffer);
    for (let index = 0; index + 46 < bytes.length; index++) {
      if (view.getUint32(index, true) === 0x02014b50) {
        const nameLength = view.getUint16(index + 28, true);
        const name = new TextDecoder().decode(bytes.subarray(index + 46, index + 46 + nameLength));
        if (name === 'menu-background.png') view.setUint32(index + 24, 0x7fffffff, true);
      }
    }
    expect(Object.keys((await importSkin(new File([bytes], 'skin.osk'))).files)).toEqual(['hitcircle.png']);
  });

  it('normalizes malformed ini values and preserves defaults', () => {
    const parsed = parseSkinIni('\uFEFF[Fonts]\nHitCirclePrefix: ../escape\nHitCircleOverlap: NaN\n[Colours]\nCombo1: 256,0,0\nCombo2: 1,2,3\n[General]\nName: Empty');
    expect(parsed.config).toMatchObject({ hitCirclePrefix: 'default', hitCircleOverlap: -2, comboColours: [[1, 2, 3]] });
    expect(parsed.warnings).toHaveLength(3);
  });

  it('reads JPEG and lossless WebP dimensions without rendering', () => {
    const jpeg = new Uint8Array([255, 216, 255, 192, 0, 8, 8, 0, 20, 0, 30, 1, 255, 217]);
    expect(skinImageSize(jpeg, 'hitcircle.jpg')).toEqual({ width: 30, height: 20 });
    const webp = new Uint8Array(26); const view = new DataView(webp.buffer);
    view.setUint32(0, 0x52494646); view.setUint32(4, 18, true); view.setUint32(8, 0x57454250); view.setUint32(12, 0x5650384c); webp[20] = 0x2f;
    view.setUint32(21, (29 | (19 << 14)), true);
    expect(skinImageSize(webp, 'hitcircle.webp')).toEqual({ width: 30, height: 20 });
  });

  it('rejects animated PNG and WebP before browser decoding', () => {
    const apng = new Uint8Array(53); apng.set(png());
    const a = new DataView(apng.buffer); a.setUint32(33, 8); a.setUint32(37, 0x6163544c);
    expect(() => skinImageSize(apng, 'hitcircle.png')).toThrow('动画 PNG');
    const webp = new Uint8Array(30); const w = new DataView(webp.buffer);
    w.setUint32(0, 0x52494646); w.setUint32(4, 22, true); w.setUint32(8, 0x57454250); w.setUint32(12, 0x56503858); webp[20] = 2;
    expect(() => skinImageSize(webp, 'hitcircle.webp')).toThrow('动画 WebP');
  });
});
