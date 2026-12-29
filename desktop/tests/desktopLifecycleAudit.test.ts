import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDesktopStore } from '@/desktop/desktopStore';
import { DEFAULT_CLIENT_SETTINGS, type AuthStateSnapshot, type BootstrapInfo } from '@/desktop/tauriApi';

describe('desktop lifecycle & auth audit regressions (A07, A08, A15/X02, A20, A28)', () => {
  const initialDesktopState = useDesktopStore.getState();

  beforeEach(() => {
    useDesktopStore.setState(initialDesktopState, true);
  });

  afterEach(() => {
    useDesktopStore.setState(initialDesktopState, true);
    vi.restoreAllMocks();
  });

  it('A20: desktopStore.setAuth and setBootstrap reject stale auth generations', () => {
    const baseUser = {
      id: 10,
      osu_id: 100,
      username: 'NewUser',
      avatar: '',
      profile_url: 'https://osu.ppy.sh/users/100',
      country: 'CN',
      pp: null,
      accuracy: null,
      rank: null,
      bio: '',
      role: 'user' as const,
      status: 'normal' as const,
      status_reason: '',
      created_at: '2026-12-25T00:00:00Z',
    };
    const newer: AuthStateSnapshot = {
      signedIn: true,
      user: baseUser,
      generation: 5,
      online: true,
    };
    const stale: AuthStateSnapshot = {
      signedIn: false,
      user: null,
      generation: 3,
      online: true,
    };
    const equalNext: AuthStateSnapshot = {
      signedIn: true,
      user: { ...baseUser, username: 'NewUserRefreshed', role: 'admin' },
      generation: 5,
      online: true,
    };

    useDesktopStore.getState().setAuth(newer);
    expect(useDesktopStore.getState().auth).toEqual(newer);

    // Lower generation must be ignored
    useDesktopStore.getState().setAuth(stale);
    expect(useDesktopStore.getState().auth).toEqual(newer);

    // Stale bootstrap payload arriving after an hsb://auth-changed event must not regress auth
    const staleBootstrap: BootstrapInfo = {
      origin: 'http://127.0.0.1:17777',
      port: 17777,
      usedPreferredPort: true,
      apiBase: 'https://hitsoundbox.com',
      dataRoot: 'C:/Data',
      version: '2026.12.25',
      settings: DEFAULT_CLIENT_SETTINGS,
      auth: stale,
      saveRecoveryFailed: false,
    };
    useDesktopStore.getState().setBootstrap(staleBootstrap);
    expect(useDesktopStore.getState().auth).toEqual(newer);

    // Equal or higher generation updates auth
    useDesktopStore.getState().setAuth(equalNext);
    expect(useDesktopStore.getState().auth).toEqual(equalNext);
  });

  it('A07: DesktopShell offers workshop-discard exit path on double-dirty failure and protects destroyWindow with try/finally', () => {
    const src = readFileSync(resolve('src/desktop/DesktopShell.tsx'), 'utf8');
    // Double-dirty exit must offer an escape hatch to discard workshop draft and continue closing
    expect(src).toContain('skipWorkshopFlush');
    expect(src).toContain('offerDiscardWorkshop');
    expect(src).toContain('executeFlushAndClose(saveBeforeClose, true)');
    // destroyWindow must be inside try/finally that always resets closingInProgressRef
    const execBlock = src.slice(src.indexOf('const executeFlushAndClose'), src.indexOf('useEffect(() => {\n    if (!isTauriRuntime()) return;\n    return registerFrontendOtaReloadFlush'));
    expect(execBlock).toMatch(/try\s*\{[\s\S]*await destroyWindow\(\);[\s\S]*\}\s*finally\s*\{[\s\S]*closingInProgressRef\.current = false;/);
    // Auth snapshot handler in DesktopShell must enforce monotonic generation
    expect(src).toContain('if (snap.generation < useDesktopStore.getState().auth.generation)');
  });

  it('A20: Sidebar enforces monotonic auth generation on refresh and delegates logout to useStore.logout()', () => {
    const src = readFileSync(resolve('src/desktop/Sidebar.tsx'), 'utf8');
    expect(src).toContain('if (snap.generation < useDesktopStore.getState().auth.generation)');
    const logoutBlock = src.slice(src.indexOf('const handleLogout = async () =>'), src.indexOf('const unreadText ='));
    expect(logoutBlock).toContain('await useStore.getState().logout()');
    expect(logoutBlock).not.toContain('authLogout()');
  });

  it('A08 & A15(X02): EditorView flushes MIDI-only dirty saves to Songs and preserves mascotPreviewRef on apply failure', () => {
    const src = readFileSync(resolve('src/editor/EditorView.tsx'), 'utf8');
    // A08: flushBeforeClose(wantSave=true) captures midiDirtyRef before flushing MIDI and proceeds to saveNowRef when midiWasDirty
    const flushBlock = src.slice(src.indexOf("else if (msg.type === 'flushBeforeClose')"), src.indexOf("else if (msg.type === 'openSendMap')"));
    expect(flushBlock).toContain('const midiWasDirty = midiDirtyRef.current;');
    expect(flushBlock).toContain('if (!history.dirty && !midiWasDirty) return midiOk;');

    // A15(X02): applyEditProposal must NOT clear mascotPreviewRef before applyMascotEditProposal succeeds
    const applyBlock = src.slice(src.indexOf('applyEditProposal: async (proposal: MapsetToolsProposal) =>'), src.indexOf('rollbackEdit: async (token: MapsetToolsRollbackToken) =>'));
    const callIdx = applyBlock.indexOf('await applyMapsetToolsProposal(');
    const clearIdx = applyBlock.indexOf('mascotPreviewRef.current = null;');
    expect(callIdx).toBeGreaterThan(-1);
    expect(clearIdx).toBeGreaterThan(callIdx);
  });

  it('A28: LocalBeatmapLibraryPage guards handleOpenInEditor against concurrent double-click re-entry', () => {
    const src = readFileSync(resolve('src/desktop/LocalBeatmapLibraryPage.tsx'), 'utf8');
    const openBlock = src.slice(src.indexOf('const openingInFlightRef = useRef(false);'), src.indexOf('const handleOpenInEditorSync = useCallback'));
    expect(openBlock).toContain('if (openingInFlightRef.current) return;');
    expect(openBlock).toContain('openingInFlightRef.current = true;');
    expect(openBlock).toContain('openingInFlightRef.current = false;');
  });
});
