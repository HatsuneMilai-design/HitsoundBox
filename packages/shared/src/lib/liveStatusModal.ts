import { create } from 'zustand';

export interface LiveStatusFallback {
  hostUsername?: string;
  hostOsuId?: number;
  hostAvatar?: string;
  title?: string;
}

interface LiveStatusModalState {
  open: boolean;
  roomCode: string | null;
  fallback: LiveStatusFallback | null;
  openLiveStatusModal: (roomCode: string, fallback?: LiveStatusFallback | null) => void;
  closeLiveStatusModal: () => void;
}

export const useLiveStatusModalStore = create<LiveStatusModalState>()((set) => ({
  open: false,
  roomCode: null,
  fallback: null,
  openLiveStatusModal: (roomCode, fallback = null) => {
    const clean = roomCode.trim().toLowerCase();
    if (!clean) return;
    set({ open: true, roomCode: clean, fallback });
  },
  closeLiveStatusModal: () => set({ open: false }),
}));

export function openLiveStatusModal(roomCode: string, fallback?: LiveStatusFallback | null): void {
  useLiveStatusModalStore.getState().openLiveStatusModal(roomCode, fallback ?? null);
}

export function closeLiveStatusModal(): void {
  useLiveStatusModalStore.getState().closeLiveStatusModal();
}
