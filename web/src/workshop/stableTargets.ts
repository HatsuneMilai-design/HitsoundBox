import { OFFICIAL_STABLE_SOUNDS } from '../lib/officialStable';
const LABELS: Record<string, string> = {
  hitnormal: '普通击打', hitwhistle: '哨音', hitfinish: '重击', hitclap: '拍手',
  sliderslide: '滑动循环', slidertick: '滑条刻度', sliderwhistle: '滑条哨音循环',
  spinnerspin: '转盘循环', spinnerbonus: '转盘奖励', menuback: '菜单返回', menuclick: '菜单轻点', menuhit: '菜单确认',
  count: '倒计时节拍', count1s: '倒计时 1', count2s: '倒计时 2', count3s: '倒计时 3', readys: '准备提示', gos: '开始提示',
  applause: '合成掌声', combobreak: '断连提示', failsound: '失败提示', sectionfail: '段落失败', sectionpass: '段落通过',
};
export const STABLE_TARGETS = OFFICIAL_STABLE_SOUNDS.map(sound => {
  const [directory, file] = sound.path.split('/'), stem = file.replace(/\.[^.]+$/, '');
  const role = directory === 'taiko' ? stem.replace(/^taiko-(normal|soft)-/, '') : stem;
  const group = sound.category.split('/').at(-1) ?? '';
  const bank = directory === 'taiko' ? stem.split('-')[1] : directory;
  return { source: sound.path, filename: `${['normal', 'soft', 'drum'].includes(directory) ? directory + '-' : ''}${stem}.wav`, directory, group, bank, role, label: directory === 'taiko' ? `${bank === 'soft' ? 'Soft' : 'Normal'} · ${LABELS[role]}` : LABELS[role] };
});
export const STABLE_GROUPS = [...new Set(STABLE_TARGETS.map(target => target.group))];
const filenames = new Set(STABLE_TARGETS.map(target => target.filename));
export const isStableTarget = (value: unknown): value is string => typeof value === 'string' && filenames.has(value);
