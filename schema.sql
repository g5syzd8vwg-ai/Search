CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  languages TEXT NOT NULL DEFAULT 'en,ru',
  domains TEXT NOT NULL DEFAULT '',
  exclusions TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'Medium',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  relevance REAL NOT NULL DEFAULT 0,
  severity TEXT NOT NULL DEFAULT 'Low',
  url_hash TEXT NOT NULL,
  event_key TEXT,
  incident_type TEXT NOT NULL DEFAULT 'other',
  discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(topic_id) REFERENCES topics(id) ON DELETE CASCADE,
  UNIQUE(topic_id, url_hash)
);
CREATE INDEX IF NOT EXISTS idx_items_discovered ON items(discovered_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_topic ON items(topic_id);
CREATE INDEX IF NOT EXISTS idx_items_event_key ON items(event_key);
CREATE INDEX IF NOT EXISTS idx_items_incident_type ON items(incident_type);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  subscription_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS monthly_usage (
  month_key TEXT PRIMARY KEY,
  search_calls INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS monitor_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_scan_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'not_started',
  last_message TEXT NOT NULL DEFAULT '',
  next_topic_offset INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO monitor_state (id, last_status) VALUES (1, 'not_started');
