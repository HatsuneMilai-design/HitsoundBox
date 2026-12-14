// osu! star-rating spectrum (1:1 port from LocalBeatmapLibraryPage.cpp)
export function difficultyColor(stars: number | null): string {
  if (stars === null || !Number.isFinite(stars)) return '#514958';
  const stops: Array<[number, number]> = [
    [0.1, 0x4290fb],
    [1.25, 0x4fc0ff],
    [2.0, 0x4fffd5],
    [2.5, 0x7cff4f],
    [3.3, 0xf6f05c],
    [4.2, 0xff8068],
    [4.9, 0xff4e6f],
    [5.8, 0xc645b8],
    [6.7, 0x6563de],
    [7.7, 0x18158e],
    [9.0, 0x000000],
  ];
  if (stars < stops[0][0]) return '#aaaaaa';
  for (let i = 0; i + 1 < stops.length; i++) {
    if (stars >= stops[i + 1][0]) continue;
    const t = (stars - stops[i][0]) / (stops[i + 1][0] - stops[i][0]);
    const a = stops[i][1];
    const b = stops[i + 1][1];
    const ar = (a >> 16) & 0xff;
    const ag = (a >> 8) & 0xff;
    const ab = a & 0xff;
    const br = (b >> 16) & 0xff;
    const bg = (b >> 8) & 0xff;
    const bb = b & 0xff;
    const r = Math.round(ar + (br - ar) * t);
    const g = Math.round(ag + (bg - ag) * t);
    const bl = Math.round(ab + (bb - ab) * t);
    return `rgb(${r}, ${g}, ${bl})`;
  }
  return '#18158e';
}

export function difficultyTextColor(stars: number | null): string {
  if (stars === null || !Number.isFinite(stars)) return '#a5a0c0';
  return stars >= 6.5 ? '#ffd966' : '#1b1420';
}

export function difficultyBorder(stars: number | null): string | undefined {
  return stars !== null && Number.isFinite(stars) && stars >= 6.7 ? '1px solid #484365' : undefined;
}

export function formatDifficultyStars(stars: number | null): string {
  return stars !== null && Number.isFinite(stars) ? `${stars.toFixed(2)} ★` : '— ★';
}

export function formatDifficultyMode(mode: string): string {
  switch (mode) {
    case 'osu':
      return 'osu!';
    case 'taiko':
      return 'osu!taiko';
    case 'fruits':
      return 'osu!catch';
    case 'mania':
      return 'osu!mania';
    default:
      return mode;
  }
}

export function formatDifficultyDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '—';
  const rounded = Math.round(seconds);
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export type BeatmapStatusTone = 'ranked' | 'loved' | 'qualified' | 'pending' | 'graveyard';

export function formatBeatmapStatusBadge(
  status: string | null | undefined,
): { label: string; tone: BeatmapStatusTone } | null {
  switch (status) {
    case 'ranked':
    case 'approved':
      return { label: 'Ranked', tone: 'ranked' };
    case 'loved':
      return { label: 'Loved', tone: 'loved' };
    case 'qualified':
      return { label: 'Qualified', tone: 'qualified' };
    case 'pending':
    case 'wip':
      return { label: '待审核', tone: 'pending' };
    case 'graveyard':
      return { label: '坟图', tone: 'graveyard' };
    default:
      return null;
  }
}
