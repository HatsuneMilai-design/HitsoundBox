ALTER TABLE event_review_reviewers
  ADD COLUMN role TEXT NOT NULL DEFAULT 'reviewer' CHECK(role IN ('reviewer', 'lead'));
