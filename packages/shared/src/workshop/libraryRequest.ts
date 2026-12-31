// 首页／收藏中的显式“工坊编辑”交接，只保留最后一项，不存音频或绕过服务器权限。
import type { SoundEntry } from '../types';
import { apiSessionVersion } from '../lib/api';
let pending: { entry: SoundEntry; session: number } | null = null;
export function requestWorkshopEdit(entry: SoundEntry): void { pending = { entry: { ...entry }, session: apiSessionVersion() }; }
export function takeWorkshopEdit(): SoundEntry | null { const value = pending; pending = null; return value?.session === apiSessionVersion() ? value.entry : null; }
export function clearWorkshopEdit(): void { pending = null; }
