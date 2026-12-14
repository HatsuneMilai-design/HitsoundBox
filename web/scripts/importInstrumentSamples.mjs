// 一次性导入四套已获用户同意的CC0乐器原始WAV；仅解析SFZ中的音高元数据，不执行音源程序。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readWavMetadata } from '../src/workshop/wavMetadata.ts';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const input = path.resolve(process.argv[2] ?? path.join(os.homedir(), 'Downloads', 'osu-instrument-samples'));
const output = path.join(root, 'public/samples/instruments');
const slash = value => value.split(path.sep).join('/').split(String.fromCharCode(92)).join('/');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function files(dir) {
  const result = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== '.git') result.push(...await files(file));
    else if (entry.isFile()) result.push(file);
  }
  return result.sort();
}
async function readMap(dir, keyForSample) {
  const map = new Map();
  for (const file of (await files(dir)).filter(file => file.toLowerCase().endsWith('.sfz') && !/[/\\]t[12][/\\]|_tp\.sfz$/i.test(file))) {
    const text = (await fs.readFile(file, 'utf8')).replace(/\/\/[^\r\n]*/g, '');
    const prefix = slash(/\bdefault_path\s*=\s*([^\r\n]+)/i.exec(text)?.[1].trim() ?? '');
    for (const region of text.split(/<region>/i).slice(1)) {
      const sample = /\bsample\s*=\s*([^\r\n]+)/i.exec(region)?.[1].trim();
      // 未写中心键的C音沿用SFZ标准默认60；不从文件名猜测八度。
      const note = /\bpitch_keycenter\s*=\s*(\d+)/i.exec(region)?.[1] ?? /\bkey\s*=\s*(\d+)/i.exec(region)?.[1] ?? '60';
      if (!sample || /fb_(bkg|micro)\.wav$/i.test(sample)) continue;
      const key = keyForSample(prefix + slash(sample));
      if (!key) continue;
      const previous = map.get(key);
      if (previous !== undefined && previous !== Number(note)) throw new Error(`音高映射冲突：${key}, ${previous}/${note}`);
      map.set(key, Number(note));
    }
  }
  return map;
}
const configs = [
  { id: 'upright-kw', dir: 'kw/UprightPianoKW-SFZ-20220221', samples: 'samples', archive: 'UprightPianoKW-SFZ-20220221.7z', title: 'KW 立式钢琴', author: 'Gonzalo / Roberto / FreePats', url: 'https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html', license: 'cc0.txt', readme: 'readme.txt' },
  { id: 'classical-guitar', dir: 'classical/SpanishClassicalGuitar-SFZ-20190618', samples: 'samples', archive: 'SpanishClassicalGuitar-SFZ-20190618.7z', title: '西班牙古典吉他', author: 'Roberto / FreePats', url: 'https://freepats.zenvoid.org/Guitar/acoustic-guitar.html', license: 'cc0.txt', readme: 'readme.txt' },
  { id: 'black-green-guitars', dir: 'blackgreen', samples: 'Samples', archive: 'Karoryfer_Black_And_Green_Guitars_1000.zip', title: 'Black And Green 电吉他', author: 'Brian Wood / Karoryfer Samples', url: 'https://shop.karoryfer.com/pages/free-black-and-green-guitars', license: 'LICENSE', readme: 'readme.txt' },
  { id: 'vsco-violin', dir: 'VSCO-2-CE', samples: 'Strings', title: 'VSCO 小提琴', author: 'Sam Gossner / Versilian Studios', url: 'https://github.com/sgossner/VSCO-2-CE', license: 'LICENSE', readme: 'Readme.txt', revision: '440300901dfe9275fd84e0b7763af1f8443ae62e', mappingRevision: '6dd651d55dde97fd4028699be9d4481f26917891' },
];
const labels = { ord: '拨弦', stac: '短音', ham: '击弦', btb: '琴桥后拨弦', rel: '松弦', fb: '反馈' };
const packs = [];
await fs.mkdir(output, { recursive: true });
for (const config of configs) {
  const dir = path.join(input, config.dir), sampleDir = path.join(dir, config.samples);
  const mapDir = config.id === 'vsco-violin' ? path.join(input, 'violin-mappings') : dir;
  const map = await readMap(mapDir, sample => {
    if (config.id === 'vsco-violin') return sample.includes('Strings/') ? sample.slice(sample.indexOf('Strings/') + 8) : null;
    return sample.includes(`${config.samples}/`) ? sample.slice(sample.indexOf(`${config.samples}/`) + config.samples.length + 1) : null;
  });
  const samples = [], skipped = [];
  for (const source of (await files(sampleDir)).filter(file => /\.wav$/i.test(file))) {
    const file = slash(path.relative(sampleDir, source)), bytes = await fs.readFile(source);
    if (!/^[a-zA-Z0-9_./ #()-]+\.wav$/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`不安全的采样路径：${file}`);
    const info = readWavMetadata(bytes), rootNote = map.get(file);
    if (rootNote === undefined || info.duration < .005 || info.duration > 30 || bytes.length > 20 * 1024 * 1024) {
      skipped.push({ file, rootNote: rootNote ?? null, duration: info.duration, bytes: bytes.length }); continue;
    }
    let category, label, velocity = null, roundRobin = null;
    if (config.id === 'upright-kw') { category = /vH\.wav$/.test(file) ? '强奏' : '弱奏'; label = `钢琴${category}`; velocity = category === '强奏' ? 127 : 80; }
    else if (config.id === 'classical-guitar') { category = '尼龙弦拨奏'; label = '古典吉他'; }
    else if (config.id === 'black-green-guitars') {
      const [guitar, articulation] = file.split('/');
      category = `${guitar === 'green' ? 'Green' : 'Black'} · ${labels[articulation] ?? articulation}`;
      label = category;
      roundRobin = Number(/_rr(\d+)/.exec(file)?.[1]) || null;
      velocity = /_mf_/.test(file) ? 84 : /_f_/.test(file) ? 127 : /_p_/.test(file) ? 42 : null;
    } else {
      const [section, articulation] = file.split('/');
      category = `${section === 'Solo Violin' ? '独奏' : '小提琴组'} · ${/pizz/i.test(articulation) ? '拨奏' : /spic/i.test(articulation) ? '跳弓' : /trem/i.test(articulation) ? '震音' : '长弓颤音'}`;
      label = category;
      velocity = /_f\.wav$/.test(file) ? 127 : /_p\.wav$/.test(file) ? 64 : null;
    }
    const target = path.join(output, config.id, file);
    await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes);
    samples.push({ file, label, category, rootNote, velocity, roundRobin, bytes: bytes.length, ...info, sha256: hash(bytes) });
  }
  samples.sort((a, b) => a.rootNote - b.rootNote || a.file.localeCompare(b.file, 'en'));
  const license = await fs.readFile(path.join(dir, config.license), 'utf8');
  if (!/CC0|Creative Commons CC0|public domain dedication/i.test(license)) throw new Error(`${config.id} 缺少CC0许可`);
  await fs.writeFile(path.join(output, `${config.id}-license.txt`), license);
  await fs.copyFile(path.join(dir, config.readme), path.join(output, `${config.id}-readme.txt`));
  const pack = { id: config.id, ...(config.archive ? { archiveSha256: hash(await fs.readFile(path.join(input, config.archive))) } : { revision: config.revision, mappingRevision: config.mappingRevision }), samples, skipped };
  packs.push(pack);
  console.log(`${config.id}: ${samples.length} WAV, ${samples.reduce((n, sample) => n + sample.bytes, 0)} bytes; ${skipped.length} skipped`, JSON.stringify(skipped.slice(0, 12)));
}
await fs.writeFile(path.join(output, 'catalog.json'), JSON.stringify({ version: 1, packs }));
await fs.writeFile(path.join(output, 'SOURCES.txt'), configs.map(config => `${config.title}\nAuthor: ${config.author}\nSource: ${config.url}\nLicense: CC0 1.0 Universal, https://creativecommons.org/publicdomain/zero/1.0/\n${config.archive ? `Archive: ${config.archive}` : `Source revision: ${config.revision}; SFZ pitch metadata revision: ${config.mappingRevision}`}\nOriginal WAV audio copied byte-for-byte, without trimming, normalization or re-encoding. Only samples with a pitched SFZ mapping (including its standard default key center) and within the workshop's 30-second/20-MiB single-file limits are included; exclusions are listed in catalog.json.\n`).join('\n') + '\nSFZ files are read only for sample pitch metadata, not executed. These are individual samples, not a reproduction of the original sampler mappings, loops, velocity switching or complete instrument programs. Only the original samples are CC0; this does not relicense the website or users\' subsequent creations. No Japanese instruments are included.\n');
