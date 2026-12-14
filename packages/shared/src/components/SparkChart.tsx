import { useDeviceAdaptation } from '../lib/useDeviceAdaptation';
/**
 * SparkChart — tiny pure SVG line chart (14-day trends on the admin dashboard).
 * Hand-rolled polyline + axis labels; only touch layouts scale to the available width.
 */
export function SparkChart({
  values,
  labels,
  width = 420,
  height = 120,
  color = '#FF66AB',
}: {
  values: number[];
  labels: string[]; // same length as values (YYYY-MM-DD)
  width?: number;
  height?: number;
  color?: string;
}) {
  const adaptDevice = useDeviceAdaptation();
  const padL = 26;
  const padR = 6;
  const padT = 8;
  const padB = 18;
  const w = width - padL - padR;
  const h = height - padT - padB;
  const max = Math.max(1, ...values);
  const n = Math.max(1, values.length - 1);
  const px = (i: number) => padL + (i / n) * w;
  const py = (v: number) => padT + h - (v / max) * h;
  const points = values.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
  // x labels: first / middle / last (MM-DD)
  const mid = Math.floor(values.length / 2);
  const tickIdx = [...new Set([0, mid, values.length - 1])].filter((i) => i >= 0);

  return (
    <svg width={width} height={height} viewBox={adaptDevice ? `0 0 ${width} ${height}` : undefined} className={adaptDevice ? "block h-auto max-w-full" : "block"} role="img" aria-label="趋势图">
      {/* grid lines */}
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line
            x1={padL}
            x2={width - padR}
            y1={py(max * f)}
            y2={py(max * f)}
            stroke="#28243c"
            strokeWidth={1}
          />
          <text x={padL - 4} y={py(max * f) + 3} textAnchor="end" fontSize={8} fill="#726c9d">
            {Math.round(max * f)}
          </text>
        </g>
      ))}
      {/* area + line */}
      <polygon
        points={`${padL},${py(0)} ${points} ${(width - padR).toFixed(1)},${py(0)}`}
        fill={color}
        opacity={0.12}
      />
      <polyline points={points} fill="none" stroke={color} strokeWidth={1.5} />
      {/* x ticks */}
      {tickIdx.map((i) => (
        <text key={i} x={px(i)} y={height - 4} textAnchor="middle" fontSize={8} fill="#726c9d">
          {(labels[i] ?? '').slice(5)}
        </text>
      ))}
    </svg>
  );
}
