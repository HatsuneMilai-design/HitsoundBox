import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_AUDIO_WARNING_STORAGE_KEY,
  detectUnsupportedAudioBrowser,
  dismissBrowserAudioWarning,
  isBrowserAudioWarningDismissed,
} from '@/lib/browserCompatibility';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mock = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  vi.stubGlobal('localStorage', mock);
  return mock;
}

describe('detectUnsupportedAudioBrowser', () => {
  it('detects Zen and Firefox family browsers', () => {
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0',
      ),
    ).toBe('firefox');
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Zen/1.0.2b',
      ),
    ).toBe('firefox');
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/132.0 Mobile/15E148 Safari/605.1.15',
      ),
    ).toBe('firefox');
  });

  it('detects Safari on macOS and iOS', () => {
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      ),
    ).toBe('safari');
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('safari');
  });

  it('allows Chrome, Edge, WebView2, Opera, Brave, Vivaldi, and empty UA', () => {
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBeNull();
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBeNull();
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toBeNull();
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0',
      ),
    ).toBeNull();
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Vivaldi/7.0',
      ),
    ).toBeNull();
    expect(
      detectUnsupportedAudioBrowser(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBeNull();
    expect(detectUnsupportedAudioBrowser('')).toBeNull();
  });
});

describe('browser audio warning dismissal persistence', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists dismissal flag in localStorage', () => {
    expect(isBrowserAudioWarningDismissed()).toBe(false);
    dismissBrowserAudioWarning();
    expect(localStorage.getItem(BROWSER_AUDIO_WARNING_STORAGE_KEY)).toBe('1');
    expect(isBrowserAudioWarningDismissed()).toBe(true);
  });

  it('handles localStorage failures gracefully', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
    });
    expect(isBrowserAudioWarningDismissed()).toBe(false);
    expect(() => dismissBrowserAudioWarning()).not.toThrow();
  });
});
