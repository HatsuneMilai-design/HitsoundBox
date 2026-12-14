import { Pencil, Pin, PinOff, Plus, X } from 'lucide-react';
import {
  MAX_WHEEL_SECTORS,
  WHEEL_DEADZONE_RADIUS,
  WHEEL_OUTER_RADIUS,
  formatSampleIndexLabel,
  hitTestWheelSector,
  sectorAngles,
  type SampleIndexWheelSlot,
} from './hitsound/sampleIndexWheel';
import './SampleIndexRadialMenu.css';

export interface SampleIndexRadialMenuProps {
  open: boolean;
  centerX: number;
  centerY: number;
  slots: readonly SampleIndexWheelSlot[];
  hoveredSector: number | null;
  armedIndex: number | null;
  onHoverSector: (sector: number | null) => void;
  onSelectIndex: (index: number | null) => void;
  onRenameIndex: (index: number) => void;
  onTogglePinIndex?: (index: number) => void;
  onAddPinnedIndex?: () => void;
  onClose: () => void;
}

const INNER_R = WHEEL_DEADZONE_RADIUS + 4;
const OUTER_R = WHEEL_OUTER_RADIUS;
const LABEL_R = (INNER_R + OUTER_R) / 2 + 2;
const SIZE = OUTER_R * 2;
const CX = OUTER_R;
const CY = OUTER_R;

function describeAnnularSector(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  startAngle: number,
  endAngle: number,
): string {
  const x1 = cx + outerR * Math.cos(startAngle);
  const y1 = cy + outerR * Math.sin(startAngle);
  const x2 = cx + outerR * Math.cos(endAngle);
  const y2 = cy + outerR * Math.sin(endAngle);
  const x3 = cx + innerR * Math.cos(endAngle);
  const y3 = cy + innerR * Math.sin(endAngle);
  const x4 = cx + innerR * Math.cos(startAngle);
  const y4 = cy + innerR * Math.sin(startAngle);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;
  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z',
  ].join(' ');
}

export function SampleIndexRadialMenu(props: SampleIndexRadialMenuProps) {
  if (!props.open) return null;

  const slots = props.slots;
  const centerHovered = props.hoveredSector === null;

  const updateHoverFromPoint = (clientX: number, clientY: number) => {
    const next = hitTestWheelSector(
      clientX - props.centerX,
      clientY - props.centerY,
      slots.length,
      WHEEL_DEADZONE_RADIUS,
    );
    if (next !== props.hoveredSector) props.onHoverSector(next);
  };

  return (
    <div
      className="hsb-radial-backdrop"
      data-testid="sample-index-wheel-backdrop"
      data-motion="none"
      onPointerMove={(e) => updateHoverFromPoint(e.clientX, e.clientY)}
      onContextMenu={(e) => {
        e.preventDefault();
        const sector = hitTestWheelSector(
          e.clientX - props.centerX,
          e.clientY - props.centerY,
          slots.length,
          WHEEL_DEADZONE_RADIUS,
        );
        if (sector !== null && slots[sector]) {
          props.onRenameIndex(slots[sector].index);
        }
      }}
      onPointerDown={(e) => {
        if (e.button === 2) return;
        const sector = hitTestWheelSector(
          e.clientX - props.centerX,
          e.clientY - props.centerY,
          slots.length,
          WHEEL_DEADZONE_RADIUS,
        );
        if (sector === null) {
          props.onSelectIndex(null);
        } else if (slots[sector]) {
          props.onSelectIndex(slots[sector].index);
        } else {
          props.onClose();
        }
      }}
    >
      <div
        className="hsb-radial-root"
        data-testid="sample-index-wheel"
        style={{ left: props.centerX, top: props.centerY, width: SIZE, height: SIZE }}
      >
        <svg className="hsb-radial-svg" width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
          {slots.length === 1 ? (
            <path
              data-testid={`wheel-sector-${slots[0].index}`}
              className={`hsb-radial-sector${props.hoveredSector === 0 ? ' is-hovered' : ''}${props.armedIndex === slots[0].index ? ' is-armed' : ''}`}
              d={[
                `M ${CX} ${CY - OUTER_R}`,
                `A ${OUTER_R} ${OUTER_R} 0 1 1 ${CX} ${CY + OUTER_R}`,
                `A ${OUTER_R} ${OUTER_R} 0 1 1 ${CX} ${CY - OUTER_R}`,
                `M ${CX} ${CY - INNER_R}`,
                `A ${INNER_R} ${INNER_R} 0 1 0 ${CX} ${CY + INNER_R}`,
                `A ${INNER_R} ${INNER_R} 0 1 0 ${CX} ${CY - INNER_R}`,
              ].join(' ')}
              fillRule="evenodd"
            />
          ) : (
            slots.map((slot, i) => {
              const { startAngle, endAngle } = sectorAngles(i, slots.length);
              const isHovered = props.hoveredSector === i;
              const isArmed = props.armedIndex === slot.index;
              return (
                <path
                  key={slot.index}
                  data-testid={`wheel-sector-${slot.index}`}
                  className={`hsb-radial-sector${isHovered ? ' is-hovered' : ''}${isArmed ? ' is-armed' : ''}`}
                  d={describeAnnularSector(CX, CY, INNER_R, OUTER_R, startAngle, endAngle)}
                />
              );
            })
          )}

          <circle
            data-testid="wheel-center-deadzone"
            className={`hsb-radial-center${centerHovered ? ' is-hovered' : ''}`}
            cx={CX}
            cy={CY}
            r={WHEEL_DEADZONE_RADIUS}
          />
        </svg>

        <div className={`hsb-radial-center-text${centerHovered ? ' is-hovered' : ''}`}>
          <span>{props.armedIndex !== null ? '取消备用' : '不选'}</span>
          <span className="hsb-radial-center-sub">松手确认</span>
        </div>

        {slots.map((slot, i) => {
          const { midAngle } = sectorAngles(i, slots.length);
          const lx = CX + LABEL_R * Math.cos(midAngle);
          const ly = CY + LABEL_R * Math.sin(midAngle);
          const isHovered = props.hoveredSector === i;
          const isArmed = props.armedIndex === slot.index;
          return (
            <div
              key={slot.index}
              className="hsb-radial-slot"
              style={{ left: lx, top: ly }}
              data-testid={`wheel-slot-label-${slot.index}`}
            >
              <div className={`hsb-radial-slot-head${isHovered ? ' is-hovered' : ''}`}>
                <span>#{slot.index}</span>
                {isArmed && <span className="text-[9px] text-[#ff8dc4]">· 备用</span>}
              </div>
              <div
                className={`hsb-radial-slot-name${isHovered ? ' is-hovered' : ''}`}
                title={slot.label}
              >
                {slot.label}
              </div>
              {isHovered && (
                <div className="hsb-radial-slot-actions">
                  <button
                    type="button"
                    className="hsb-radial-mini-btn"
                    title="重命名序号组（或右键扇区）"
                    data-testid={`wheel-rename-${slot.index}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onRenameIndex(slot.index);
                    }}
                  >
                    <Pencil size={10} />
                  </button>
                  {!slot.isDefault && props.onTogglePinIndex && (
                    <button
                      type="button"
                      className="hsb-radial-mini-btn"
                      title={slot.pinned ? '取消固定到圆盘' : '固定到圆盘'}
                      data-testid={`wheel-pin-${slot.index}`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onTogglePinIndex?.(slot.index);
                      }}
                    >
                      {slot.pinned ? <PinOff size={10} /> : <Pin size={10} />}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}

        <div
          className="hsb-radial-footer"
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <span>松开 Tab 选中 · 右键扇区命名 · Esc 关闭</span>
          {props.onAddPinnedIndex && slots.length < MAX_WHEEL_SECTORS && (
            <button
              type="button"
              className="hsb-radial-add-btn"
              data-testid="wheel-add-pinned"
              onClick={(e) => {
                e.stopPropagation();
                props.onAddPinnedIndex?.();
              }}
            >
              <Plus size={11} />
              添加常用
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface ArmedSampleIndexBadgeProps {
  index: number | null;
  names?: Readonly<Record<string, string>>;
  onClear: () => void;
}

export function ArmedSampleIndexBadge(props: ArmedSampleIndexBadgeProps) {
  if (props.index === null) return null;
  return (
    <div
      className="hsb-armed-badge"
      data-testid="armed-sample-index-badge"
      title="下次对选中/右键物件加音效时将自动写入该序号组（仅生效一次）；也可按住 Tab 移到中心取消"
    >
      <span>备用 {formatSampleIndexLabel(props.index, props.names)}</span>
      <span className="hsb-armed-badge-sub">下次加音效生效</span>
      <button
        type="button"
        className="hsb-armed-badge-clear"
        aria-label="取消备用序号"
        data-testid="armed-sample-index-clear"
        onClick={props.onClear}
      >
        <X size={11} />
      </button>
    </div>
  );
}
