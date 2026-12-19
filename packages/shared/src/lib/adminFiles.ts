import { useRef, useState } from 'react';

export function validAdminAudioBatch(files: readonly Pick<File, 'name' | 'size'>[]) {
  return files.length > 0 && files.length <= 50
    && files.every(file => file.size > 0 && /\.(wav|ogg|mp3)$/i.test(file.name))
    && files.reduce((bytes, file) => bytes + file.size, 0) <= 32 * 1024 * 1024;
}

interface FileRow { library_id: number; is_system: number; path: string }

export function adminFilePolicy(row: FileRow, isSuper: boolean) {
  const { path, library_id: id } = row;
  const overlay = !!row.is_system && path.startsWith('__extra__/');
  const writable = !row.is_system || (isSuper && overlay);
  const parts = path.split('/');
  const playable = Number.isSafeInteger(id) && id > 0 && /\.(wav|ogg|mp3)$/i.test(path)
    && !path.includes('\\') && parts.every(part => part && part !== '.' && part !== '..');
  const encoded = parts.map(encodeURIComponent).join('/');
  // Community filenames can also start with __extra__/. Only system rows own that namespace.
  const url = !playable ? null : !row.is_system ? '/community/' + id + '/' + encoded
    : overlay ? '/sounds-extra/' + encoded.slice('__extra__/'.length) : '/sounds/' + encoded;
  return { writable, overlay, url };
}

/** The ref closes the gap between a click and the next render, including confirmation dialogs. */
export function useAdminFileAction() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  async function run(work: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return { busy, run };
}
