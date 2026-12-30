# Internet Intelligence Monitor (IIM) — Free Edition 0.3.0 Maritime

This branch adds deterministic maritime event triage to the existing Cloudflare Workers + D1 + Tavily PWA. AI API remains disabled.

## Added capabilities
- Classifies returned snippets as accident, maritime security, mixed, investigation, or other.
- Detects collision, grounding, fire, explosion, sinking/capsize, flooding, machinery/propulsion failure, cargo/container loss, pollution, person overboard, injury/fatality and security attack indicators.
- Extracts vessel, date and location only when recognizable text patterns are present.
- Displays a source-based brief, recommendation (Изучить / Проверить / Наблюдать), relevance and evidence-confidence disclosure.
- Adds event fingerprint and incident type fields. URL dedupe remains; fingerprints are grouping hints only and are not safe automatic merge keys.

## Migration
Back up D1 first. On existing DB, run once:
```sql
ALTER TABLE items ADD COLUMN event_key TEXT;
ALTER TABLE items ADD COLUMN incident_type TEXT NOT NULL DEFAULT 'other';
CREATE INDEX IF NOT EXISTS idx_items_event_key ON items(event_key);
CREATE INDEX IF NOT EXISTS idx_items_incident_type ON items(incident_type);
```
For a fresh DB, use schema.sql. Do not run ALTER statements twice.

## Limits
Classification and entity extraction use only the title and provider snippet. They do not verify primary pages, causes, casualty numbers or legal responsibility. Missing vessel/date/location values remain blank rather than guessed. Event fingerprints are heuristic and may not group paraphrases or may group unrelated stories. Search remains one combined Tavily query per hourly batch to preserve the free-tier cost guard. Test on a preview deployment before promoting to main.
