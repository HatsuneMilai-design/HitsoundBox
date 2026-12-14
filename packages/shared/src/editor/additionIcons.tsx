// Addition 大按钮自绘图标（布局整改：参考 osu!stable 右侧大按钮，现代化审美——
// 扁平/渐变/柔和几何形，贴合 #ff66ab 粉色系深色主题；内联 SVG，无 emoji、无外部位图）。
// 三个图标统一规格：viewBox 0 0 120 72、5px 圆头描边、粉色→紫色渐变（激活）/ currentColor（未激活）。
// whistle = 口哨声波（声点 + 三条渐开弧）；finish = 镲片（碟面 + 圆顶 + 支架 + 放射线）；
// clap = 拍手（双掌 + 碰撞星芒）。渐变 id 各图标唯一（同页共存不撞 defs）。

export interface AdditionIconProps {
  active: boolean;
}

const GRAD_STOPS = (
  <>
    <stop offset="0" stopColor="#ff66ab" />
    <stop offset="1" stopColor="#c084fc" />
  </>
);

export function WhistleIcon({ active }: AdditionIconProps) {
  const tone = active ? 'url(#adi-whistle-grad)' : 'currentColor';
  return (
    <svg viewBox="0 0 120 72" width="96" height="58" aria-hidden="true">
      <defs>
        <linearGradient id="adi-whistle-grad" x1="0" y1="0" x2="1" y2="1">
          {GRAD_STOPS}
        </linearGradient>
      </defs>
      <circle cx="34" cy="36" r="15" fill={tone} opacity={active ? 0.22 : 0.12} />
      <circle cx="34" cy="36" r="8" fill={tone} />
      <path d="M44.3 21.3 A18 18 0 0 1 44.3 50.7" fill="none" stroke={tone} strokeWidth="5" strokeLinecap="round" opacity="0.9" />
      <path d="M50.1 13.1 A28 28 0 0 1 50.1 58.9" fill="none" stroke={tone} strokeWidth="5" strokeLinecap="round" opacity="0.6" />
      <path d="M55.8 4.9 A38 38 0 0 1 55.8 67.1" fill="none" stroke={tone} strokeWidth="5" strokeLinecap="round" opacity="0.35" />
    </svg>
  );
}

export function FinishIcon({ active }: AdditionIconProps) {
  const tone = active ? 'url(#adi-finish-grad)' : 'currentColor';
  return (
    <svg viewBox="0 0 120 72" width="96" height="58" aria-hidden="true">
      <defs>
        <linearGradient id="adi-finish-grad" x1="0" y1="0" x2="1" y2="1">
          {GRAD_STOPS}
        </linearGradient>
      </defs>
      <ellipse cx="60" cy="40" rx="34" ry="12" fill={tone} opacity={active ? 0.18 : 0.1} />
      <ellipse cx="60" cy="40" rx="34" ry="12" fill="none" stroke={tone} strokeWidth="5" strokeLinecap="round" />
      <ellipse cx="60" cy="40" rx="19" ry="6.5" fill="none" stroke={tone} strokeWidth="4" strokeLinecap="round" opacity="0.55" />
      <ellipse cx="60" cy="33" rx="9" ry="6" fill={tone} />
      <line x1="60" y1="52" x2="60" y2="66" stroke={tone} strokeWidth="5" strokeLinecap="round" />
      <line x1="20" y1="18" x2="13" y2="11" stroke={tone} strokeWidth="4" strokeLinecap="round" opacity="0.5" />
      <line x1="100" y1="18" x2="107" y2="11" stroke={tone} strokeWidth="4" strokeLinecap="round" opacity="0.5" />
    </svg>
  );
}

export function ClapIcon({ active }: AdditionIconProps) {
  const tone = active ? 'url(#adi-clap-grad)' : 'currentColor';
  return (
    <svg viewBox="0 0 120 72" width="96" height="58" aria-hidden="true">
      <defs>
        <linearGradient id="adi-clap-grad" x1="0" y1="0" x2="1" y2="1">
          {GRAD_STOPS}
        </linearGradient>
      </defs>
      <rect x="16" y="30" width="36" height="16" rx="8" transform="rotate(-18 34 38)" fill={tone} />
      <rect x="68" y="30" width="36" height="16" rx="8" transform="rotate(18 86 38)" fill={tone} opacity="0.75" />
      <line x1="60" y1="8" x2="60" y2="19" stroke={tone} strokeWidth="5" strokeLinecap="round" />
      <line x1="47" y1="13" x2="53.5" y2="22" stroke={tone} strokeWidth="4" strokeLinecap="round" opacity="0.7" />
      <line x1="73" y1="13" x2="66.5" y2="22" stroke={tone} strokeWidth="4" strokeLinecap="round" opacity="0.7" />
    </svg>
  );
}

export const ADDITION_ICONS = {
  whistle: WhistleIcon,
  finish: FinishIcon,
  clap: ClapIcon,
} as const;
