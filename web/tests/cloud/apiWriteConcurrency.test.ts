import { describe, expect, it } from 'vitest';
import { addFileTag, insertBoard } from '../../cloud/src/db';
import { getUserNotificationPrefs, saveUserNotificationPrefs } from '../../cloud/src/notificationPrefs';
import { securityDbFixture } from './securityDbFixture';

describe('atomic business limits and partial preferences', () => {
  it('merges simultaneous disjoint patches for new and existing rows', async () => {
    const f = securityDbFixture();
    try {
      for (const value of [true,false]) {
        await Promise.all([saveUserNotificationPrefs(f.db,1,{notifyUpdates:value}), saveUserNotificationPrefs(f.db,1,{notifyFollowedLive:value})]);
        expect(await getUserNotificationPrefs(f.db,1)).toEqual({notifyUpdates:value, notifyFollowedLive:value});
      }
    } finally { f.sqlite.close(); }
  });
  it('admits only one distinct tag and board for their last slots; an existing tag stays idempotent', async () => {
    const f = securityDbFixture();
    try {
      f.sqlite.exec("INSERT INTO users(id,osu_id,username) VALUES(1,1,'test'); INSERT INTO libraries(id,owner_id,library_name) VALUES(1,1,'test')");
      for (let i=0;i<19;i++) f.sqlite.prepare("INSERT INTO file_tags(library_id,path,tag) VALUES(1,'a',?)").run(String(i));
      for (let i=0;i<99;i++) f.sqlite.prepare("INSERT INTO sound_boards(user_id,name,mapping) VALUES(1,?,'{}')").run(String(i));
      expect((await Promise.all(['x','y'].map(tag=>addFileTag(f.db,1,'a',tag)))).filter(Boolean)).toHaveLength(1);
      expect(await addFileTag(f.db,1,'a','0')).toBe(true);
      expect((await Promise.all(['x','y'].map(name=>insertBoard(f.db,1,name,{})))).filter(Boolean)).toHaveLength(1);
      expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM file_tags').get()?.n).toBe(20);
      expect(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sound_boards').get()?.n).toBe(100);
    } finally { f.sqlite.close(); }
  });
});
