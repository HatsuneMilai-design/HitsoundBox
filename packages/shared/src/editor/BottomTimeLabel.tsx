// 底部时间标签（2026-10-08 性能整改）：自己订阅播放头时间 store，播放中只有它每 33ms 重渲染，
// 编辑器根组件不再为时间显示整树重渲染。

import { useSyncExternalStore } from 'react';
import { formatTime } from './core/formatTime';
import type { ValueStore } from './core/valueStore';

export function BottomTimeLabel(props: { time: ValueStore<number>; trackDuration: number }) {
  const time = useSyncExternalStore(props.time.subscribe, props.time.get);
  return (
    <span className="shrink-0 font-mono text-[13px] text-zinc-300" data-testid="bottom-time">
      {formatTime(time)}
      {props.trackDuration > 0 ? ` / ${formatTime(props.trackDuration)}` : ''}
    </span>
  );
}
