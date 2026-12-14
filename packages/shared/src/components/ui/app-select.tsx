import * as React from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react';

import { cn } from '../../lib/utils';
import './app-select.css';

/**
 * AppSelect：原生 <select> 的主题化替代（2026-11-25 lazer 视觉统一）。
 * 原生下拉弹出的是系统样式菜单（白边、系统字体、勾选标记），与深色主题冲突。
 * 这里沿用原生 select 的写法（value / onChange / <option> / <optgroup>），内部换成 Radix Select：
 * - className 落在触发按钮上，页面原有布局类继续生效；
 * - onChange 收到形如 change 事件的对象（event.target.value），调用方无需改动；
 * - Radix 不允许空字符串值，"" 在内部映射为哨兵值再映射回来。
 */

const EMPTY_VALUE = '__hsb_select_empty__';
const toInternal = (value: string) => (value === '' ? EMPTY_VALUE : value);
const toExternal = (value: string) => (value === EMPTY_VALUE ? '' : value);

interface OptionDef {
  key: string;
  value: string;
  label: React.ReactNode;
  text: string;
  disabled: boolean;
}

type EntryDef =
  | { kind: 'option'; option: OptionDef }
  | { kind: 'group'; key: string; label: string; options: OptionDef[] };

function textOf(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'bigint') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement(node)) return textOf((node.props as { children?: React.ReactNode }).children);
  return '';
}

interface OptionElementProps {
  value?: string | number | readonly string[];
  disabled?: boolean;
  label?: string;
  children?: React.ReactNode;
}

function collect(children: React.ReactNode, into: (option: OptionDef) => void, counter: { n: number }, groupDisabled: boolean): void {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    const props = child.props as OptionElementProps;
    if (child.type === React.Fragment) {
      collect(props.children, into, counter, groupDisabled);
      return;
    }
    if (child.type !== 'option') return;
    const text = textOf(props.children);
    const value = props.value === undefined ? (props.label ?? text) : String(props.value);
    into({
      key: `${counter.n++}:${value}`,
      value,
      label: props.children ?? props.label,
      text: props.label ?? text,
      disabled: groupDisabled || !!props.disabled,
    });
  });
}

function parseEntries(children: React.ReactNode, entries: EntryDef[], counter: { n: number }): void {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    const props = child.props as OptionElementProps;
    if (child.type === React.Fragment) {
      parseEntries(props.children, entries, counter);
      return;
    }
    if (child.type === 'optgroup') {
      const options: OptionDef[] = [];
      collect(props.children, (option) => options.push(option), counter, !!props.disabled);
      entries.push({ kind: 'group', key: `g${counter.n++}`, label: props.label ?? '', options });
      return;
    }
    if (child.type === 'option') collect(child, (option) => entries.push({ kind: 'option', option }), counter, false);
  });
}

export interface AppSelectProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'value' | 'defaultValue' | 'onChange' | 'children' | 'type'> {
  value?: string | number;
  defaultValue?: string | number;
  /** 与原生 select 相同：以 change 事件形状回调（读取 event.target.value）。 */
  onChange?: (event: React.ChangeEvent<HTMLSelectElement>) => void;
  /** <option> / <optgroup>，可嵌套在 Fragment、数组与条件表达式中。 */
  children?: React.ReactNode;
  name?: string;
  required?: boolean;
  /** 额外加在弹出菜单上的类名。 */
  contentClassName?: string;
}

/** 与 editorModal 的 Esc 守卫约定的标记：菜单打开时弹窗不接管 Esc。 */
export const APP_SELECT_CONTENT_ATTR = 'data-hsb-select-content';

const stopKeyPropagation = (event: React.KeyboardEvent) => {
  // 与原生 select 一致：获焦时的按键不再冒泡到 document / window 上的编辑器、工坊等全局快捷键
  // （它们按 tagName === 'SELECT' 放行原生下拉）。只停原生冒泡，React 祖先处理器（如弹窗 Tab 焦点陷阱）照常收到。
  event.nativeEvent.stopPropagation();
};

export const AppSelect = React.forwardRef<HTMLButtonElement, AppSelectProps>(function AppSelect(
  { value, defaultValue, onChange, children, name, required, disabled, className, contentClassName, onKeyDown, ...triggerProps },
  ref,
) {
  const entries = React.useMemo(() => {
    const list: EntryDef[] = [];
    parseEntries(children, list, { n: 0 });
    return list;
  }, [children]);
  const options = React.useMemo(
    () => entries.flatMap((entry) => (entry.kind === 'option' ? [entry.option] : entry.options)),
    [entries],
  );

  const controlled = value !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = React.useState<string | undefined>(
    defaultValue === undefined ? undefined : String(defaultValue),
  );
  const firstEnabled = options.find((option) => !option.disabled) ?? options[0];
  const current = controlled ? String(value) : (uncontrolledValue ?? firstEnabled?.value ?? '');
  // 与原生一致：值不在选项中时显示第一项。
  const selected = options.find((option) => option.value === current) ?? options[0];

  const handleValueChange = (next: string) => {
    const external = toExternal(next);
    if (!controlled) setUncontrolledValue(external);
    if (!onChange) return;
    const target = { value: external, name: name ?? '' };
    onChange({ target, currentTarget: target } as unknown as React.ChangeEvent<HTMLSelectElement>);
  };

  const renderOption = (option: OptionDef) => (
    <SelectPrimitive.Item
      key={option.key}
      value={toInternal(option.value)}
      disabled={option.disabled}
      textValue={option.text}
      className="hsb-select-item"
    >
      <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="hsb-select-indicator">
        <CheckIcon aria-hidden="true" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );

  return (
    <SelectPrimitive.Root
      value={toInternal(current)}
      onValueChange={handleValueChange}
      disabled={disabled}
      name={name}
      required={required}
    >
      <SelectPrimitive.Trigger
        ref={ref}
        className={cn('hsb-select-trigger', className)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          stopKeyPropagation(event);
        }}
        {...triggerProps}
      >
        <SelectPrimitive.Value className="hsb-select-value">{selected?.label ?? ''}</SelectPrimitive.Value>
        <SelectPrimitive.Icon asChild>
          <ChevronDownIcon className="hsb-select-icon" aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          className={cn('hsb-select-content', contentClassName)}
          // 编辑器约定（同 EditorMenuBar）：浮层打开期间暂停背后的编辑器快捷键与滚轮。
          data-editor-modal="true"
          {...{ [APP_SELECT_CONTENT_ATTR]: '' }}
          onKeyDown={stopKeyPropagation}
        >
          <SelectPrimitive.ScrollUpButton className="hsb-select-scroll">
            <ChevronUpIcon aria-hidden="true" />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="hsb-select-viewport">
            {entries.map((entry) =>
              entry.kind === 'option' ? (
                renderOption(entry.option)
              ) : (
                <SelectPrimitive.Group key={entry.key} className="hsb-select-group">
                  <SelectPrimitive.Label className="hsb-select-label">{entry.label}</SelectPrimitive.Label>
                  {entry.options.map(renderOption)}
                </SelectPrimitive.Group>
              ),
            )}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="hsb-select-scroll">
            <ChevronDownIcon aria-hidden="true" />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
});
