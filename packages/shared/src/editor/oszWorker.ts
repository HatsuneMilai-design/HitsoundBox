import { zipSync } from 'fflate';
import { importOsz, unzipOsz, type OszArchive } from './import/oszImport';

export type OszWorkerRequest =
  | { kind: 'unpack'; input: Uint8Array }
  | { kind: 'parse'; archive: OszArchive; difficultyEntry: string; difficultyStars?: Record<string, number> }
  | { kind: 'pack'; files: Record<string, Uint8Array>; level: 0 | 6 };

export function processOsz(request: OszWorkerRequest) {
  if (request.kind === 'parse') {
    return importOsz(request.archive, {
      difficultyEntry: request.difficultyEntry,
      ...(request.difficultyStars ? { difficultyStars: request.difficultyStars } : {}),
    });
  }
  return request.kind === 'unpack' ? unzipOsz(request.input) : zipSync(request.files, { level: request.level });
}
