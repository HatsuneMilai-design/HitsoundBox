export type UnsupportedAudioBrowser = 'firefox' | 'safari';

export const BROWSER_AUDIO_WARNING_STORAGE_KEY = 'hsb.browserAudioWarningDismissed.v1';

const FIREFOX_FAMILY_RE = /Firefox\/|FxiOS\/|Zen\//i;
const SAFARI_RE = /Safari\//i;
const CHROMIUM_OR_ALT_RE = /Chrome\/|Chromium\/|CriOS\/|Edg\/|EdgA\/|EdgiOS\/|OPR\/|Opera\/|Vivaldi\/|Brave\/|Arc\//i;

/**
 * Detects browsers whose Web Audio decoding/output engines commonly cause
 * audio offset, waveform misalignment, or stuttering on HitsoundBox Web.
 */
export function detectUnsupportedAudioBrowser(userAgent?: string): UnsupportedAudioBrowser | null {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  if (!ua) return null;
  if (FIREFOX_FAMILY_RE.test(ua)) return 'firefox';
  if (SAFARI_RE.test(ua) && !CHROMIUM_OR_ALT_RE.test(ua)) return 'safari';
  return null;
}

export function isBrowserAudioWarningDismissed(): boolean {
  try {
    return typeof localStorage !== 'undefined'
      && localStorage.getItem(BROWSER_AUDIO_WARNING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissBrowserAudioWarning(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BROWSER_AUDIO_WARNING_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}
