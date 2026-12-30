-- Apply once to an existing IIM D1 database after taking a backup.
ALTER TABLE items ADD COLUMN event_key TEXT;
ALTER TABLE items ADD COLUMN incident_type TEXT NOT NULL DEFAULT 'other';
CREATE INDEX IF NOT EXISTS idx_items_event_key ON items(event_key);
CREATE INDEX IF NOT EXISTS idx_items_incident_type ON items(incident_type);
