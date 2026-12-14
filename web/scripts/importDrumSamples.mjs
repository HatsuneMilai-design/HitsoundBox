// 一次性登记用户授权的三个正式采样包。只导出原始WAV、来源和许可证，不安装或运行包内内容。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { readWavMetadata } from '../src/workshop/wavMetadata.ts';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const input = path.resolve(process.argv[2] ?? path.join(os.homedir(), 'Downloads', 'osu-drum-samples'));
const out = path.join(root, 'public/samples/drums');
const defs = [
  ['black-pearl', 'BLACK_PEARL_2023_repack.zip', 128],
  ['red-zeppelin', 'RED_ZEPPELIN_2023_repack.zip', 128],
  ['gogodze', 'Gogodze_Phu_Vol_II_v1.001.zip', 1701],
];
const gg = { hc: ['踩镲', '闭合踩镲'], hf: ['踩镲', '脚踏踩镲'], hh: ['踩镲', '半开踩镲'], hl: ['踩镲', '松闭踩镲'], ho: ['踩镲', '开放踩镲'], ht: ['踩镲', '紧闭踩镲'], ks: ['底鼓', '底鼓'], sc: ['军鼓', '军鼓中央'], se: ['军鼓', '军鼓边缘'], ss: ['军鼓', '军鼓敲边'], th: ['通鼓', '高音通鼓'], tm: ['通鼓', '中音通鼓'], tl: ['通鼓', '低音通鼓'] };
const avlName = stem => stem.replace(/^\d+-/, '').replace(/-\d+$/, '').replace(/SnareEdge/g, '军鼓边缘').replace(/SideStick/g, '军鼓敲边').replace(/Snare/g, '军鼓').replace(/Kick/g, '底鼓').replace(/FloorTomEdge/g, '落地通鼓边缘').replace(/FloorTom/g, '落地通鼓').replace(/TomEdge/g, '通鼓边缘').replace(/Tom/g, '通鼓').replace(/HatClosed/g, '闭合踩镲').replace(/HatPedal/g, '脚踏踩镲').replace(/HatSemi/g, '半开踩镲').replace(/HatSwish/g, '踩镲Swish').replace(/CrashChoke/g, '止音Crash').replace(/RideChoke/g, '止音Ride').replace(/HandClap/g, '拍手').replace(/StickClick/g, '鼓棒敲击').replace(/Tambourine/g, '铃鼓').replace(/Cowbell/g, '牛铃').replace(/Maracas/g, '沙锤');
const packs = [];
await fs.mkdir(out, { recursive: true });
const cc = await fetch('https://creativecommons.org/licenses/by-sa/3.0/legalcode.txt', { signal: AbortSignal.timeout(30000) });
if (!cc.ok) throw new Error('无法取得CC-BY-SA完整许可');
await fs.writeFile(path.join(out, 'cc-by-sa-3.0.txt'), await cc.text());
for (const [id, filename, count] of defs) {
  const archive = await fs.readFile(path.join(input, filename)); let bytes = 0, files = 0;
  const unpacked = unzipSync(archive, { filter: entry => {
    if (!/\.wav$|\/LICENSE$|\/readme\.txt$|\.sfz$/i.test(entry.name)) return false;
    if (++files > 2000 || entry.originalSize > 20 * 1024 * 1024 || (bytes += entry.originalSize) > 512 * 1024 * 1024) throw new Error('源包超出采样导入预算');
    return true;
  } });
  const samples = [];
  for (const [entry, data] of Object.entries(unpacked)) {
    if (!/\.wav$/i.test(entry)) continue;
    const file = entry.split('/').slice(id === 'gogodze' ? 2 : 1).join('/');
    if (!/^[a-zA-Z0-9_./ -]+\.wav$/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('不安全的音频路径');
    const info = readWavMetadata(data), stem = path.basename(file, '.wav');
    let category, label, mic = '', velocity = null, roundRobin = null;
    if (id === 'gogodze') {
      const match = /^(\w+)_vl(\d+)_rr(\d+)$/.exec(stem);
      if (!match || !gg[match[1]]) throw new Error('未知Gogodze声部 '+stem);
      [category, label] = gg[match[1]]; mic = file.split('/')[0]; velocity = Number(match[2]); roundRobin = Number(match[3]);
    } else {
      category = /Kick/.test(stem) ? '底鼓' : /Snare|SideStick/.test(stem) ? '军鼓' : /Tom/.test(stem) ? '通鼓' : /Hat/.test(stem) ? '踩镲' : /Crash|Ride|Splash/.test(stem) ? '镲片' : '打击乐';
      label = avlName(stem); velocity = /-(\d+)$/.test(stem) ? Number(/-(\d+)$/.exec(stem)[1]) : null;
    }
    const target = path.join(out, id, file); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, data);
    samples.push({ file, label, category, mic, velocity, roundRobin, bytes: data.length, ...info, sha256: createHash('sha256').update(data).digest('hex') });
  }
  if (samples.length !== count) throw new Error(`${id}: 预期${count}，实际${samples.length}`);
  samples.sort((a, b) => a.file.localeCompare(b.file, 'en'));
  if (id === 'gogodze') {
    const license = Object.entries(unpacked).find(([name]) => name.endsWith('/LICENSE'));
    if (!license) throw new Error('Gogodze缺少许可');
    await fs.writeFile(path.join(out, 'cc0-1.0.txt'), license[1]);
  }
  packs.push({ id, archiveSha256: createHash('sha256').update(archive).digest('hex'), samples });
  console.log(`${id}: ${samples.length} WAV, ${samples.reduce((sum, sample) => sum + sample.bytes, 0)} bytes, max ${Math.max(...samples.map(sample => sample.duration)).toFixed(3)}s`);
}
await fs.writeFile(path.join(out, 'catalog.json'), JSON.stringify({ version: 1, packs }));
await fs.writeFile(path.join(out, 'SOURCES.txt'), `Black Pearl and Red Zeppelin\nAuthor: Glen MacArthur / AVL Drumkits\nSource: https://www.bandshed.net/avldrumkits/\nLicense: CC-BY-SA 3.0 Unported, https://creativecommons.org/licenses/by-sa/3.0/\nOriginal WAV samples copied byte-for-byte from the 2023 repack ZIPs; no audio changes.\n\nGogodze Phu Vol II v1.001\nAuthor: Karoryfer Lecolds / Karoryfer Samples\nSource: https://shop.karoryfer.com/pages/free-gogodze-phu-vol-ii\nLicense: CC0 1.0 Universal, https://creativecommons.org/publicdomain/zero/1.0/\nOriginal WAV samples copied byte-for-byte; GUI/SFZ programs are not executed or included.\n\nOnly these audio samples use the above sample licenses, not the entire website code. Processing and exporting AVL-derived samples must retain attribution and the applicable ShareAlike license.\n`);
