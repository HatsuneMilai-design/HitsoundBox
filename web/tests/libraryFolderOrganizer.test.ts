import { describe, expect, it } from 'vitest';
import {
  applyDeleteFile,
  applyDeleteFolder,
  applyMoveFile,
  applyRenameFolder,
  applyRenameOrMoveFilePath,
  buildOrganizerFolderTree,
  collectFolderPaths,
  computeOrganizeManifestSha256,
  computeOrganizePayload,
  toOrganizerDraftFiles,
  validateCreateFolder,
  validateOrganizeBatchLimit,
  type OrganizerSourceFile,
} from '@/lib/libraryFolderOrganizer';

function sound(path: string): OrganizerSourceFile {
  const name = path.split('/').pop() ?? path;
  const idx = path.lastIndexOf('/');
  return {
    name,
    path,
    category: idx >= 0 ? path.slice(0, idx) : '',
    format: name.split('.').pop() ?? 'wav',
    size: 128,
    duration: 0.5,
  };
}

describe('libraryFolderOrganizer', () => {
  it('构建多级文件夹树并统计直属与子孙文件数量', () => {
    const initial = [sound('root.wav'), sound('drums/kick/a.wav'), sound('drums/snare.wav')];
    const draft = toOrganizerDraftFiles(initial);
    const custom = new Set(['empty', 'drums/empty-sub']);
    const tree = buildOrganizerFolderTree(draft, custom);

    expect(tree.path).toBe('');
    expect(tree.directCount).toBe(1);
    expect(tree.totalCount).toBe(3);
    expect(tree.children.map((c) => c.path)).toEqual(['drums', 'empty']);
    const drums = tree.children[0];
    expect(drums.directCount).toBe(1);
    expect(drums.totalCount).toBe(2);
    expect(drums.children.map((c) => c.path)).toEqual(['drums/empty-sub', 'drums/kick']);
    expect(drums.children[1].totalCount).toBe(1);
  });

  it('校验新建子文件夹，拒绝重名（含大小写冲突）和非法名称', () => {
    const draft = toOrganizerDraftFiles([sound('Drums/kick.wav')]);
    const folders = collectFolderPaths(draft, new Set(['Fx']));

    expect(validateCreateFolder('', 'drums', folders).ok).toBe(false);
    expect(validateCreateFolder('Drums', '../bad', folders).ok).toBe(false);
    expect(validateCreateFolder('Drums', 'a/b', folders).ok).toBe(false);
    const ok = validateCreateFolder('Drums', 'Kick', folders);
    expect(ok).toEqual({ ok: true, folderPath: 'Drums/Kick' });
  });

  it('重命名文件夹会级联更新其下所有子目录和文件路径，且支持仅大小写变更', () => {
    const draft = toOrganizerDraftFiles([
      sound('Drums/kick/a.wav'),
      sound('Drums/snare.wav'),
      sound('Other/hat.wav'),
    ]);
    const custom = new Set(['Drums/empty']);

    const renamed = applyRenameFolder(draft, custom, 'Drums', 'Percussion');
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.newFolderPath).toBe('Percussion');
    expect(renamed.files.map((f) => f.path)).toEqual([
      'Percussion/kick/a.wav',
      'Percussion/snare.wav',
      'Other/hat.wav',
    ]);
    expect(renamed.customFolders.has('Percussion/empty')).toBe(true);

    const caseOnly = applyRenameFolder(renamed.files, renamed.customFolders, 'Percussion', 'percussion');
    expect(caseOnly.ok).toBe(true);
    if (!caseOnly.ok) return;
    expect(caseOnly.newFolderPath).toBe('percussion');

    const conflict = applyRenameFolder(caseOnly.files, caseOnly.customFolders, 'percussion', 'other');
    expect(conflict.ok).toBe(false);
  });

  it('删除文件夹会连同其下子目录及所有音效文件一并移除，并生成准确的批量删除载荷', () => {
    const initial = [sound('Drums/kick/a.wav'), sound('Drums/snare.wav'), sound('root.wav')];
    const draft = toOrganizerDraftFiles(initial);
    const custom = new Set(['Drums/empty', 'KeepEmpty']);

    const removed = applyDeleteFolder(draft, custom, 'Drums');
    expect(removed.deletedCount).toBe(2);
    expect(removed.files.map((f) => f.path)).toEqual(['root.wav']);
    expect([...removed.customFolders]).toEqual(['KeepEmpty']);

    const payload = computeOrganizePayload(initial, removed.files);
    expect(payload).toEqual({
      moves: [],
      deletes: ['Drums/kick/a.wav', 'Drums/snare.wav'],
      hasChanges: true,
    });
  });

  it('拖拽移动文件到根目录或其他目录，检测重名冲突并在移回原目录时消除变更', () => {
    const initial = [sound('a.wav'), sound('Drums/b.wav'), sound('Drums/a.wav')];
    let draft = toOrganizerDraftFiles(initial);

    // a.wav 与 Drums/a.wav 冲突
    const conflict = applyMoveFile(draft, 'a.wav', 'Drums');
    expect(conflict.ok).toBe(false);

    // 移动 Drums/b.wav 到根目录
    const movedToRoot = applyMoveFile(draft, 'Drums/b.wav', '');
    expect(movedToRoot.ok).toBe(true);
    if (!movedToRoot.ok) return;
    draft = movedToRoot.files;
    expect(computeOrganizePayload(initial, draft)).toEqual({
      moves: [{ from: 'Drums/b.wav', to: 'b.wav' }],
      deletes: [],
      hasChanges: true,
    });

    // 移回原目录 Drums 后，hasChanges 恢复 false
    const movedBack = applyMoveFile(draft, 'b.wav', 'Drums');
    expect(movedBack.ok).toBe(true);
    if (!movedBack.ok) return;
    expect(computeOrganizePayload(initial, movedBack.files).hasChanges).toBe(false);
  });

  it('支持草稿内重命名与单文件删除，并阻止修改扩展名', () => {
    const initial = [sound('a.wav'), sound('b.ogg')];
    let draft = toOrganizerDraftFiles(initial);
    expect(applyRenameOrMoveFilePath(draft, 'a.wav', 'a.ogg').ok).toBe(false);
    const renamed = applyRenameOrMoveFilePath(draft, 'a.wav', 'FX/a_new.wav');
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    draft = applyDeleteFile(renamed.files, 'b.ogg');
    expect(computeOrganizePayload(initial, draft)).toEqual({
      moves: [{ from: 'a.wav', to: 'FX/a_new.wav' }],
      deletes: ['b.ogg'],
      hasChanges: true,
    });
  });

  it('兼容 121~256 字符长文件名，阻止文件夹重命名导致子路径超出 512 字符，并校验批量载荷上限', async () => {
    const initial = [sound('a.wav')];
    const draft = toOrganizerDraftFiles(initial);
    const longFile = `${'x'.repeat(117)}.wav`;
    expect(applyRenameOrMoveFilePath(draft, 'a.wav', longFile).ok).toBe(true);

    const deepPath = ['a', ...Array(3).fill('b'.repeat(120)), `${'x'.repeat(30)}.wav`].join('/');
    const deepDraft = toOrganizerDraftFiles([sound(deepPath)]);
    const overLimitRename = applyRenameFolder(deepDraft, new Set(), 'a', 'z'.repeat(120));
    expect(overLimitRename.ok).toBe(false);

    const hugeMoves = Array.from({ length: 400 }, (_, i) => ({
      from: `${'a'.repeat(120)}/${'b'.repeat(120)}/${'c'.repeat(120)}/${i}.wav`,
      to: `${'z'.repeat(120)}/${'b'.repeat(120)}/${'c'.repeat(120)}/${i}.wav`,
    }));
    expect(validateOrganizeBatchLimit({ moves: hugeMoves, deletes: [] }).ok).toBe(false);

    const hashA = await computeOrganizeManifestSha256([{ fileId: 1, path: 'a.wav' }, { fileId: 2, path: 'b.wav' }]);
    const hashSwapped = await computeOrganizeManifestSha256([{ fileId: 1, path: 'b.wav' }, { fileId: 2, path: 'a.wav' }]);
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).not.toBe(hashSwapped);
  });
});
