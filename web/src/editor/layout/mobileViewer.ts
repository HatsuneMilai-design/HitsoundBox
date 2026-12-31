import { useSyncExternalStore } from 'react';

export const MOBILE_EDITOR_VIEWER_QUERY =
  '(max-width: 599px), ((hover: none) and (pointer: coarse) and (max-height: 500px))';

export const MOBILE_EDITOR_LANDSCAPE_QUERY =
  '(hover: none) and (pointer: coarse) and (max-height: 500px) and (min-width: 560px)';

export function mobileEditorViewerEnabled(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_EDITOR_VIEWER_QUERY)?.matches ?? false;
}

export function mobileEditorLandscapeEnabled(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(MOBILE_EDITOR_LANDSCAPE_QUERY)?.matches ?? false;
}

function subscribeQuery(queryString: string, notify: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const query = window.matchMedia(queryString);
  if (!query) return () => {};
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
}

function subscribeMobileEditorViewer(notify: () => void): () => void {
  return subscribeQuery(MOBILE_EDITOR_VIEWER_QUERY, notify);
}

function subscribeMobileEditorLandscape(notify: () => void): () => void {
  return subscribeQuery(MOBILE_EDITOR_LANDSCAPE_QUERY, notify);
}

export function useMobileEditorViewer(): boolean {
  return useSyncExternalStore(subscribeMobileEditorViewer, mobileEditorViewerEnabled, () => false);
}

export function useMobileEditorLandscape(): boolean {
  return useSyncExternalStore(subscribeMobileEditorLandscape, mobileEditorLandscapeEnabled, () => false);
}
