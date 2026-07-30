PRAGMA foreign_keys = ON;

CREATE TABLE profiles (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  slug TEXT NOT NULL UNIQUE CHECK(length(slug) = 12),
  capability_hash TEXT NOT NULL CHECK(length(capability_hash) = 64),
  payload TEXT NOT NULL CHECK(length(payload) <= 8192),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'hidden')),
  report_count INTEGER NOT NULL DEFAULT 0 CHECK(report_count >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX profiles_status_updated_idx ON profiles(status, updated_at);

CREATE TABLE profile_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL CHECK(length(session_id) = 36),
  reporter_hash TEXT NOT NULL CHECK(length(reporter_hash) = 64),
  reason TEXT NOT NULL CHECK(reason IN ('harmful', 'impersonation', 'other', 'spam')),
  created_at INTEGER NOT NULL,
  is_qa INTEGER NOT NULL DEFAULT 0 CHECK(is_qa IN (0, 1)),
  UNIQUE(profile_id, session_id),
  UNIQUE(profile_id, reporter_hash)
);

CREATE INDEX profile_reports_profile_qa_idx
  ON profile_reports(profile_id, is_qa, session_id, reporter_hash);

CREATE TABLE product_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL
    CHECK(name IN (
      'visited',
      'profile_created',
      'profile_updated',
      'profile_opened',
      'outbound_opened',
      'profile_reported',
      'profile_deleted',
      'returned'
    )),
  session_id TEXT NOT NULL CHECK(length(session_id) = 36),
  profile_id TEXT,
  day TEXT NOT NULL CHECK(length(day) = 10),
  created_at INTEGER NOT NULL,
  is_qa INTEGER NOT NULL DEFAULT 0 CHECK(is_qa IN (0, 1))
);

CREATE INDEX product_events_day_idx ON product_events(day, name, is_qa);
CREATE INDEX product_events_profile_idx ON product_events(profile_id, name, is_qa);
