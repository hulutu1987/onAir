PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA secure_delete=ON;
PRAGMA busy_timeout=3000;

-- The last approved identity remains public on existing articles during a replacement review.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tokenHash BLOB NOT NULL UNIQUE,
  publicName TEXT, avatarID TEXT UNIQUE, avatar BLOB, approvedContact TEXT UNIQUE
) STRICT;

CREATE TABLE IF NOT EXISTS profiles (
  userID TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  submissionID TEXT UNIQUE NOT NULL,
  status TEXT CHECK (status IN ('pending', 'verified', 'rejected')) NOT NULL,
  name TEXT NOT NULL, contact TEXT NOT NULL, jpeg BLOB, submittedAt TEXT NOT NULL
) STRICT;

-- Only media stories have a rank. Reposts refer directly to the canonical item.
CREATE TABLE IF NOT EXISTS stories (
  id TEXT PRIMARY KEY,
  kind TEXT CHECK (kind IN ('original', 'repost', 'media')) NOT NULL,
  owner TEXT REFERENCES users ON DELETE CASCADE,
  target TEXT REFERENCES stories ON DELETE CASCADE,
  fingerprint BLOB,
  publishedAt TEXT NOT NULL,
  payload TEXT,
  rank INTEGER,
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE(owner, target),
  UNIQUE(owner, fingerprint)
) STRICT;
CREATE INDEX IF NOT EXISTS by_target ON stories(target);
CREATE INDEX IF NOT EXISTS by_rank ON stories(rank);
CREATE INDEX IF NOT EXISTS by_time ON stories(publishedAt DESC) WHERE owner IS NOT NULL;

CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  storyID TEXT NOT NULL REFERENCES stories ON DELETE CASCADE,
  jpeg BLOB NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS by_story ON photos(storyID);

CREATE TABLE IF NOT EXISTS votes (
  storyID TEXT NOT NULL REFERENCES stories ON DELETE CASCADE,
  userID TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  vote TEXT CHECK (vote IN ('yes','no')) NOT NULL,
  PRIMARY KEY(storyID, userID)
) STRICT;

CREATE TABLE IF NOT EXISTS reports (
  storyID TEXT NOT NULL REFERENCES stories ON DELETE CASCADE,
  userID TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  reason TEXT NOT NULL, reportedAt TEXT NOT NULL,
  PRIMARY KEY(storyID, userID)
) STRICT;

CREATE TABLE IF NOT EXISTS blocks (
  userID TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  blocked TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  PRIMARY KEY(userID, blocked)
) STRICT;

CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

-- Reposts share one discussion. Audio is only returned after a visibility check.
CREATE TABLE IF NOT EXISTS comments (
  id TEXT NOT NULL PRIMARY KEY,
  storyID TEXT NOT NULL REFERENCES stories ON DELETE CASCADE,
  userID TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  text TEXT NOT NULL,
  transcript TEXT,
  voice BLOB,
  seconds REAL,
  createdAt TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS discussion_order ON comments(storyID, createdAt DESC, id DESC);
CREATE TABLE IF NOT EXISTS commentReports (
  commentID TEXT REFERENCES comments ON DELETE CASCADE,
  userID TEXT REFERENCES users ON DELETE CASCADE,
  reportedAt TEXT NOT NULL,
  PRIMARY KEY(commentID, userID)
) STRICT;
CREATE TRIGGER IF NOT EXISTS clean_discussion AFTER UPDATE OF removed ON stories
WHEN NEW.removed = 1 BEGIN
  DELETE FROM comments WHERE storyID = NEW.id;
END;
