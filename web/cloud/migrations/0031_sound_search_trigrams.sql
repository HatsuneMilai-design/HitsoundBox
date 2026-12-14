-- Keep substring search over names, paths and tags in sync with the source rows.
-- External content keeps the existing tables authoritative for search results and access control.
CREATE VIRTUAL TABLE IF NOT EXISTS sound_file_search USING fts5(
  filename, path, content='library_files', content_rowid='id', tokenize='trigram'
);
CREATE VIRTUAL TABLE IF NOT EXISTS sound_tag_search USING fts5(
  tag, content='file_tags', content_rowid='id', tokenize='trigram'
);
CREATE TRIGGER IF NOT EXISTS sound_file_search_insert AFTER INSERT ON library_files BEGIN
  INSERT INTO sound_file_search(rowid,filename,path) VALUES(NEW.id,NEW.filename,NEW.path);
END;
CREATE TRIGGER IF NOT EXISTS sound_file_search_delete AFTER DELETE ON library_files BEGIN
  INSERT INTO sound_file_search(sound_file_search,rowid,filename,path) VALUES('delete',OLD.id,OLD.filename,OLD.path);
END;
CREATE TRIGGER IF NOT EXISTS sound_file_search_update AFTER UPDATE OF id,filename,path ON library_files BEGIN
  INSERT INTO sound_file_search(sound_file_search,rowid,filename,path) VALUES('delete',OLD.id,OLD.filename,OLD.path);
  INSERT INTO sound_file_search(rowid,filename,path) VALUES(NEW.id,NEW.filename,NEW.path);
END;
CREATE TRIGGER IF NOT EXISTS sound_tag_search_insert AFTER INSERT ON file_tags BEGIN
  INSERT INTO sound_tag_search(rowid,tag) VALUES(NEW.id,NEW.tag);
END;
CREATE TRIGGER IF NOT EXISTS sound_tag_search_delete AFTER DELETE ON file_tags BEGIN
  INSERT INTO sound_tag_search(sound_tag_search,rowid,tag) VALUES('delete',OLD.id,OLD.tag);
END;
CREATE TRIGGER IF NOT EXISTS sound_tag_search_update AFTER UPDATE OF id,tag ON file_tags BEGIN
  INSERT INTO sound_tag_search(sound_tag_search,rowid,tag) VALUES('delete',OLD.id,OLD.tag);
  INSERT INTO sound_tag_search(rowid,tag) VALUES(NEW.id,NEW.tag);
END;
INSERT INTO sound_file_search(sound_file_search) VALUES('rebuild');
INSERT INTO sound_tag_search(sound_tag_search) VALUES('rebuild');
