import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CLASSIFICATION_SQL, ensureLibraryClassification, repairLibraryClassification } from '../../cloud/src/libraryClassification';
import { securityDbFixture } from './securityDbFixture';
import { downloadUrl, entryUrl, soundUrl } from '@/lib/api';
import { OFFICIAL_STABLE_SOUNDS, STABLE_BASE_URL } from '@/lib/officialStable';

describe('音效库身份迁移', () => {
  it('保留 Lasse 库及引用，将系统身份和官方覆盖文件交给 stable，重复运行不丢数据', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(readFileSync('cloud/migrations/0001_init.sql', 'utf8'));
      db.exec("ALTER TABLE libraries ADD COLUMN sound_storage TEXT NOT NULL DEFAULT ''");
      db.exec(`
        INSERT INTO library_files (library_id, filename, path, category, format, size)
          VALUES (1, 'clap.wav', 'lasse/clap.wav', 'lasse', 'wav', 12),
                 (1, 'extra.wav', '__extra__/extra.wav', '', 'wav', 24),
                 (1, 'ordinary.wav', 'abextraCD/ordinary.wav', 'abextraCD', 'wav', 24);
        INSERT INTO file_stats VALUES (1, 'lasse/clap.wav', 8, 9), (1, '__extra__/extra.wav', 3, 4);
        INSERT INTO file_tags (library_id, path, tag) VALUES (1, '__extra__/extra.wav', 'tag');
        INSERT INTO favorites (user_id, target_type, target_id) VALUES (1, 'library', '1');
        INSERT INTO favorites (user_id, target_type, target_id) VALUES (1, 'file', '1:__extra__/extra.wav');
        INSERT INTO libraries (owner_id, library_name) VALUES (1, '其他普通库');
      `);
      for (let pass = 0; pass < 2; pass++) for (const sql of CLASSIFICATION_SQL) db.exec(sql);
      const lasse = db.prepare('SELECT * FROM libraries WHERE id = 1').get();
      expect(lasse).toMatchObject({ is_system: 0, sound_storage: 'sounds', library_name: 'Lasse 音效库', owner_id: 1 });
      expect(db.prepare('SELECT * FROM users WHERE osu_id = 896613').get()).toMatchObject({ is_system_user: 0, role: 'user' });
      const official = db.prepare('SELECT * FROM libraries WHERE is_system = 1').get()!;
      expect(official.library_name).toBe('osu!音效库');
      expect(db.prepare('SELECT * FROM users WHERE id = ?').get(official.owner_id!)).toMatchObject({ username: 'osu!', osu_id: null, avatar: '/official-library-badge.svg' });
      expect(db.prepare('SELECT COUNT(*) AS n FROM library_files WHERE library_id = ?').get(official.id!)!.n).toBe(46);
      expect(db.prepare('SELECT COUNT(*) AS n FROM library_files WHERE library_id = 1').get()!.n).toBe(2);
      expect(db.prepare('SELECT * FROM file_stats WHERE library_id = 1').get()).toMatchObject({ plays: 8, downloads: 9 });
      expect(db.prepare('SELECT * FROM file_stats WHERE library_id = ?').get(official.id!)).toMatchObject({ plays: 3, downloads: 4 });
      expect(db.prepare('SELECT * FROM file_tags WHERE library_id = ?').get(official.id!)).toMatchObject({ tag: 'tag' });
      expect(db.prepare("SELECT * FROM favorites WHERE target_type = 'library'").get()).toMatchObject({ target_id: '1' });
      expect(db.prepare("SELECT * FROM favorites WHERE target_type = 'file'").get()).toMatchObject({ target_id: `${official.id}:__extra__/extra.wav` });
      expect(db.prepare("SELECT * FROM libraries WHERE library_name = '其他普通库'").get()).toMatchObject({ is_system: 0, sound_storage: '' });
    } finally {
      db.close();
    }
  });

  it.each(['升级', '恢复备份'])('从 v1 %s到 v3 时原位更新官方索引和徽标，保留引用和普通库同名文件', async mode => {
    const { sqlite, db } = securityDbFixture();
    try {
      sqlite.exec(readFileSync('cloud/migrations/0001_init.sql', 'utf8'));
      sqlite.exec(readFileSync('cloud/migrations/0006_library_classification.sql', 'utf8'));
      const official = sqlite.prepare('SELECT id, library_name FROM libraries WHERE is_system=1').get()!;
      expect(official.library_name).toBe('官方音效库');
      const id = Number(official.id);
      const sample = OFFICIAL_STABLE_SOUNDS[0];
      const path = '__stable__/' + sample.path;
      const file = sqlite.prepare('SELECT id FROM library_files WHERE library_id=? AND path=?').get(id, path)!;
      sqlite.prepare("UPDATE library_files SET filename='old.wav', size=1 WHERE id=?").run(file.id!);
      sqlite.prepare("INSERT INTO library_files(library_id,path,filename,size) VALUES(1,?,'private.wav',7)").run(path);
      sqlite.prepare('INSERT INTO file_stats VALUES(?,?,12,34)').run(id, path);
      sqlite.prepare("INSERT INTO file_tags(library_id,path,tag) VALUES(?,?,'tag')").run(id, path);
      sqlite.prepare("INSERT INTO favorites(user_id,target_type,target_id) VALUES(1,'file',?)").run(id + ':' + path);
      const version = () => sqlite.prepare("SELECT v FROM schema_meta WHERE key='library-classification'").get()!.v;
      expect(version()).toBe(1);
      if (mode === '升级') await ensureLibraryClassification(db);
      else await repairLibraryClassification(db);
      expect(version()).toBe(3);
      expect(sqlite.prepare('SELECT id, library_name FROM libraries WHERE is_system=1').all())
        .toEqual([{ id, library_name: 'osu!音效库' }]);
      expect(sqlite.prepare("SELECT avatar FROM users WHERE username='osu!' AND is_system_user=1").get())
        .toEqual({ avatar: '/official-library-badge.svg' });
      expect(sqlite.prepare('SELECT id FROM library_files WHERE library_id=? AND path=?').get(id, path)).toEqual(file);
      const lookup = sqlite.prepare('SELECT category, filename, size FROM library_files WHERE library_id=? AND path=?');
      for (const sound of OFFICIAL_STABLE_SOUNDS) {
        expect(lookup.get(id, '__stable__/' + sound.path))
          .toEqual({ category: sound.category, filename: sound.name, size: sound.size });
      }
      expect(lookup.get(1, path)).toMatchObject({ filename: 'private.wav', size: 7 });
      expect(sqlite.prepare('SELECT plays, downloads FROM file_stats WHERE library_id=? AND path=?').get(id, path))
        .toEqual({ plays: 12, downloads: 34 });
      expect(sqlite.prepare('SELECT tag FROM file_tags WHERE library_id=? AND path=?').get(id, path)).toEqual({ tag: 'tag' });
      expect(sqlite.prepare("SELECT target_id FROM favorites WHERE user_id=1 AND target_type='file'").get())
        .toEqual({ target_id: id + ':' + path });
      const changes = () => sqlite.prepare('SELECT total_changes() AS n').get()!.n;
      const before = changes();
      await ensureLibraryClassification({ ...db });
      expect(changes()).toBe(before);
    } finally {
      sqlite.close();
    }
  });

  it('官方搜索路径使用 stable 资源，旧 Lasse 路径继续使用原 URL', () => {
    const sample = OFFICIAL_STABLE_SOUNDS[0];
    const url = `${STABLE_BASE_URL}/${sample.path}`;
    expect(soundUrl(`__stable__/${sample.path}`)).toBe(url);
    expect(entryUrl({ path: `__stable__/${sample.path}` })).toBe(url);
    expect(downloadUrl(`__stable__/${sample.path}`)).toBe('/api/download?path=' + encodeURIComponent(`__stable__/${sample.path}`));
    expect(soundUrl('lasse/a #.wav')).toBe('/sounds/lasse/a%20%23.wav');
  });
});
