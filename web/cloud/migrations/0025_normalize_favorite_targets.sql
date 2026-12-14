-- Keep a row with a beatmap snapshot in preference to an empty duplicate.
-- Restrict normalization to IDs supported by the API. File paths are unrelated.
WITH ranked AS (
  SELECT f.id, ROW_NUMBER() OVER (
    PARTITION BY f.user_id, f.target_type, CAST(f.target_id AS INTEGER)
    ORDER BY s.favorite_id IS NOT NULL DESC, f.target_id=CAST(CAST(f.target_id AS INTEGER) AS TEXT) DESC, f.id DESC
  ) AS n FROM favorites f LEFT JOIN favorite_beatmap_snapshots s ON s.favorite_id=f.id
  WHERE f.target_type IN ('library','beatmap') AND length(f.target_id) BETWEEN 1 AND 20
    AND f.target_id NOT GLOB '*[^0-9]*' AND CAST(f.target_id AS INTEGER) BETWEEN 1 AND 9007199254740991
)
DELETE FROM favorites WHERE id IN (SELECT id FROM ranked WHERE n>1);
UPDATE favorites SET target_id=CAST(CAST(target_id AS INTEGER) AS TEXT)
WHERE target_type IN ('library','beatmap') AND length(target_id) BETWEEN 1 AND 20
  AND target_id NOT GLOB '*[^0-9]*' AND CAST(target_id AS INTEGER) BETWEEN 1 AND 9007199254740991
  AND target_id<>CAST(CAST(target_id AS INTEGER) AS TEXT);
