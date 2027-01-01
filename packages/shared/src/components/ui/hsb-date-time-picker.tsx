import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/utils';
import './hsb-date-time-picker.css';

interface DateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

interface CalendarCell {
  year: number;
  month: number;
  day: number;
  inMonth: boolean;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);
const POPUP_GAP = 6;
const VIEWPORT_MARGIN = 8;
const FALLBACK_WIDTH = 352;
const FALLBACK_HEIGHT = 312;

const pad2 = (n: number) => String(n).padStart(2, '0');

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function parseLocalDateTime(value: string): DateTimeParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour < 0 || hour > 23) return null;
  if (minute < 0 || minute > 59) return null;
  return { year, month, day, hour, minute };
}

function formatLocalValue(parts: DateTimeParts): string {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

function formatDisplayValue(parts: DateTimeParts): string {
  return `${parts.year}/${pad2(parts.month)}/${pad2(parts.day)} ${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

function getTodayParts(): { year: number; month: number; day: number } {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
}

function buildCalendarCells(year: number, month: number): CalendarCell[] {
  const firstDayOfWeek = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const prevMonthYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevMonthDays = daysInMonth(prevMonthYear, prevMonth);
  const currentMonthDays = daysInMonth(year, month);
  const nextMonthYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;

  const cells: CalendarCell[] = [];
  for (let i = firstDayOfWeek - 1; i >= 0; i -= 1) {
    cells.push({ year: prevMonthYear, month: prevMonth, day: prevMonthDays - i, inMonth: false });
  }
  for (let day = 1; day <= currentMonthDays; day += 1) {
    cells.push({ year, month, day, inMonth: true });
  }
  let nextDay = 1;
  while (cells.length < 42) {
    cells.push({ year: nextMonthYear, month: nextMonth, day: nextDay, inMonth: false });
    nextDay += 1;
  }
  return cells;
}

export interface HsbDateTimePickerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}

export function HsbDateTimePicker({
  value,
  onChange,
  placeholder = '选择截止时间',
  disabled = false,
  id,
  ariaLabel,
  className,
}: HsbDateTimePickerProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const hourListRef = useRef<HTMLDivElement | null>(null);
  const minuteListRef = useRef<HTMLDivElement | null>(null);

  const parsed = useMemo(() => parseLocalDateTime(value), [value]);
  const [open, setOpen] = useState(false);
  if (disabled && open) setOpen(false);
  const isOpen = open && !disabled;
  const [viewYear, setViewYear] = useState(() => parsed?.year ?? getTodayParts().year);
  const [viewMonth, setViewMonth] = useState(() => parsed?.month ?? getTodayParts().month);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: VIEWPORT_MARGIN, top: VIEWPORT_MARGIN });

  const today = getTodayParts();
  const cells = useMemo(() => buildCalendarCells(viewYear, viewMonth), [viewYear, viewMonth]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const popupEl = popupRef.current;
    const popupWidth = popupEl?.offsetWidth || FALLBACK_WIDTH;
    const popupHeight = popupEl?.offsetHeight || FALLBACK_HEIGHT;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN - POPUP_GAP;
    const spaceAbove = rect.top - VIEWPORT_MARGIN - POPUP_GAP;
    const placeAbove = spaceBelow < popupHeight && spaceAbove > spaceBelow;
    const rawTop = placeAbove ? rect.top - POPUP_GAP - popupHeight : rect.bottom + POPUP_GAP;
    const top = Math.max(VIEWPORT_MARGIN, Math.min(rawTop, vh - popupHeight - VIEWPORT_MARGIN));
    const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, vw - popupWidth - VIEWPORT_MARGIN));

    setPosition({ left, top });
  }, []);

  const closePicker = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const toggleOpen = () => {
    if (disabled) return;
    if (isOpen) {
      closePicker(false);
      return;
    }
    const seed = parsed ?? getTodayParts();
    setViewYear(seed.year);
    setViewMonth(seed.month);
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePosition();
    const centerSelected = (list: HTMLDivElement | null) => {
      if (!list) return;
      const selectedBtn = list.querySelector<HTMLButtonElement>('[data-selected="true"]');
      if (!selectedBtn) return;
      const listRect = list.getBoundingClientRect();
      const btnRect = selectedBtn.getBoundingClientRect();
      const targetTop = btnRect.top - listRect.top + list.scrollTop - list.clientHeight / 2 + selectedBtn.offsetHeight / 2;
      list.scrollTop = Math.max(0, targetTop);
    };
    centerSelected(hourListRef.current);
    centerSelected(minuteListRef.current);
    popupRef.current?.focus({ preventScroll: true });
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popupRef.current?.contains(target)) return;
      closePicker(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closePicker(true);
    };
    const onResize = () => updatePosition();
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && popupRef.current?.contains(target)) return;
      updatePosition();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [isOpen, closePicker, updatePosition]);

  const shiftMonth = (delta: number) => {
    let nextMonth = viewMonth + delta;
    let nextYear = viewYear;
    if (nextMonth < 1) {
      nextMonth = 12;
      nextYear -= 1;
    } else if (nextMonth > 12) {
      nextMonth = 1;
      nextYear += 1;
    }
    setViewYear(nextYear);
    setViewMonth(nextMonth);
  };

  const emitDate = (year: number, month: number, day: number) => {
    if (disabled) return;
    const next: DateTimeParts = {
      year,
      month,
      day,
      hour: parsed?.hour ?? 23,
      minute: parsed?.minute ?? 59,
    };
    onChange(formatLocalValue(next));
    setViewYear(year);
    setViewMonth(month);
  };

  const emitTime = (hour: number, minute: number) => {
    if (disabled) return;
    const base = parsed ?? getTodayParts();
    const next: DateTimeParts = {
      year: base.year,
      month: base.month,
      day: base.day,
      hour,
      minute,
    };
    onChange(formatLocalValue(next));
  };

  const selectedHour = parsed?.hour ?? 23;
  const selectedMinute = parsed?.minute ?? 59;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        data-open={isOpen ? 'true' : 'false'}
        className={cn('mq-input hsb-dtp-trigger', className)}
        onClick={toggleOpen}
      >
        <span className={cn('hsb-dtp-trigger-text', !parsed && 'is-placeholder')}>
          {parsed ? formatDisplayValue(parsed) : placeholder}
        </span>
        <Calendar className="hsb-dtp-trigger-icon" />
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popupRef}
            tabIndex={-1}
            className="hsb-dtp-popover"
            role="dialog"
            aria-modal="false"
            aria-label={ariaLabel || '选择日期和时间'}
            data-hsb-datetime-picker="open"
            style={{ left: `${position.left}px`, top: `${position.top}px` }}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="hsb-dtp-body">
              <div className="hsb-dtp-calendar">
                <div className="hsb-dtp-cal-head">
                  <span className="hsb-dtp-month-label">
                    {viewYear}年{pad2(viewMonth)}月
                  </span>
                  <div className="hsb-dtp-nav-group">
                    <button
                      type="button"
                      className="hsb-dtp-nav-btn"
                      aria-label="上个月"
                      onClick={() => shiftMonth(-1)}
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <button
                      type="button"
                      className="hsb-dtp-nav-btn"
                      aria-label="下个月"
                      onClick={() => shiftMonth(1)}
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                </div>

                <div className="hsb-dtp-weekdays" aria-hidden="true">
                  {WEEKDAYS.map((dayLabel) => (
                    <span key={dayLabel}>{dayLabel}</span>
                  ))}
                </div>

                <div className="hsb-dtp-days">
                  {cells.map((cell) => {
                    const isSelected =
                      parsed != null &&
                      parsed.year === cell.year &&
                      parsed.month === cell.month &&
                      parsed.day === cell.day;
                    const isToday =
                      today.year === cell.year &&
                      today.month === cell.month &&
                      today.day === cell.day;
                    return (
                      <button
                        key={`${cell.year}-${cell.month}-${cell.day}`}
                        type="button"
                        aria-label={`${cell.year}-${pad2(cell.month)}-${pad2(cell.day)}`}
                        aria-pressed={isSelected}
                        className={cn(
                          'hsb-dtp-day',
                          !cell.inMonth && 'is-outside',
                          isToday && 'is-today',
                          isSelected && 'is-selected',
                        )}
                        onClick={() => emitDate(cell.year, cell.month, cell.day)}
                      >
                        {cell.day}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="hsb-dtp-time">
                <div className="hsb-dtp-time-cols">
                  <div className="hsb-dtp-time-col">
                    <span className="hsb-dtp-time-head">时</span>
                    <div ref={hourListRef} className="hsb-dtp-time-list" aria-label="选择小时">
                      {HOURS.map((hour) => {
                        const isSelected = selectedHour === hour;
                        return (
                          <button
                            key={hour}
                            type="button"
                            data-selected={isSelected ? 'true' : 'false'}
                            aria-pressed={isSelected}
                            className={cn('hsb-dtp-time-btn', isSelected && 'is-selected')}
                            onClick={() => emitTime(hour, selectedMinute)}
                          >
                            {pad2(hour)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="hsb-dtp-time-col">
                    <span className="hsb-dtp-time-head">分</span>
                    <div ref={minuteListRef} className="hsb-dtp-time-list" aria-label="选择分钟">
                      {MINUTES.map((minute) => {
                        const isSelected = selectedMinute === minute;
                        return (
                          <button
                            key={minute}
                            type="button"
                            data-selected={isSelected ? 'true' : 'false'}
                            aria-pressed={isSelected}
                            className={cn('hsb-dtp-time-btn', isSelected && 'is-selected')}
                            onClick={() => emitTime(selectedHour, minute)}
                          >
                            {pad2(minute)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="hsb-dtp-foot">
              <button
                type="button"
                className="hsb-dtp-foot-btn is-clear"
                onClick={() => {
                  onChange('');
                  closePicker(true);
                }}
              >
                清除
              </button>
              <div className="hsb-dtp-foot-right">
                <button
                  type="button"
                  className="hsb-dtp-foot-btn"
                  onClick={() => emitDate(today.year, today.month, today.day)}
                >
                  今天
                </button>
                <button
                  type="button"
                  className="hsb-dtp-foot-btn is-confirm"
                  onClick={() => closePicker(true)}
                >
                  确定
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
