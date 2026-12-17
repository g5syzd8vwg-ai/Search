# Internet Intelligence Monitor (IIM)

Self-hosted PWA for hourly monitoring of public web sources by user-defined topics.

## Included in v0.1.1

- FastAPI application and responsive PWA interface.
- Topic profiles with language, domain and exclusion filters.
- Firecrawl Search integration.
- Optional OpenAI relevance assessment and Russian summaries.
- Conservative keyword fallback when OpenAI is not configured.
- PostgreSQL support (SQLite for local development).
- Browser Web Push subscriptions and notifications.
- Hourly Render Cron worker.
- JSON export of topics and collected findings.
- URL deduplication scoped per monitoring topic.

## Local run

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Set APP_ACCESS_TOKEN and provider keys in .env
uvicorn app.main:app --reload
```

Open http://127.0.0.1:8000. Enter the value of APP_ACCESS_TOKEN as the access key.

Run one monitoring cycle manually:

```bash
python -m worker.monitor
```

## Render deployment

The `render.yaml` Blueprint defines:
- Web service: FastAPI + PWA.
- Cron service: hourly scan at minute 0 of each hour.

Create a Render PostgreSQL database and set the same `DATABASE_URL` on both services. Configure these environment variables:

- `APP_ACCESS_TOKEN` — long random access token (web service).
- `DATABASE_URL` — Render PostgreSQL connection string.
- `FIRECRAWL_API_KEY` — required for web search.
- `OPENAI_API_KEY` — optional; enables AI relevance analysis and summaries.
- `OPENAI_MODEL` — defaults to `gpt-4.1-mini`.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — required for Web Push.

Replace the example VAPID subject with a real contact address. The cron service does not need APP_ACCESS_TOKEN.

## Important limitations

- Search coverage is limited to public pages discoverable by Firecrawl; this is not literally the entire internet.
- The scan runs hourly, so notifications are not real-time.
- Push delivery requires browser permission, a valid subscription and configured VAPID keys.
- OpenAI analysis is optional. Without it, conservative keyword matching is used and results may be less comprehensive.
- The initial shared-token authentication is an MVP mechanism, not a multi-user identity system. Add individual accounts and secure session management before broad production use.
- A fresh database is recommended for the initial deployment. Existing databases created with an earlier global URL uniqueness constraint require a schema migration before upgrading to per-topic deduplication.
- RSS parsing is not implemented in this MVP, despite the dependency being present.

## Health check

`GET /api/health` returns service status and version. API routes other than health require the `X-IIM-Token` header.

## Version

0.1.1 — initial deployable MVP package.
