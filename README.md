# Internet Intelligence Monitor (IIM) — Free Edition 0.2.1

IIM is a self-hosted PWA for monitoring public web sources using user-defined topic profiles.

## Zero-cost architecture

- Cloudflare Workers Free — API, hourly Cron Trigger and static asset delivery.
- Cloudflare D1 Free — topics, findings, monthly usage counter and browser push subscriptions.
- Tavily Search Free — public web search, with one combined request per hour.
- Web Push — browser notifications using VAPID; no paid push provider.
- AI API disabled — local keyword/relevance scoring is used. No OpenAI API calls are made.

The worker makes one combined search request per hour for a batch of up to five active topic profiles. Each topic phrase is shortened to keep the combined provider query compact. With 1–5 active topics, each is checked hourly; with 6–10 topics, each is checked about every two hours; with 11–15, about every three hours; with 16–20, about every four hours. The worker rotates batches so every active topic is covered. This is designed to stay below the 1,000 monthly Tavily free credits on a normal month. A hard guard stops searches at 900 credits in the current calendar month to leave room for usage variance and manual testing. Tavily basic search is expected to cost one credit per call; confirm current account usage in the Tavily dashboard.

Cloudflare Workers Free currently includes 100,000 requests/day. D1 Free currently includes 5 million rows read/day, 100,000 rows written/day and 5 GB total storage. These provider limits and free-plan terms can change. The app itself does not require a paid Render instance or paid PostgreSQL database.

## Deploy to Cloudflare

1. Create a free Cloudflare account.
2. In Cloudflare Dashboard, create a D1 database named iim-db.
3. Copy the database UUID and replace REPLACE_WITH_CLOUDFLARE_D1_DATABASE_ID in wrangler.jsonc.
4. Run schema.sql in the D1 database Query editor once to create the tables.
5. Connect this GitHub repository to Cloudflare Workers Builds, or deploy with Wrangler from a local terminal.
7. After the first deployment, open the Worker settings and add these runtime secrets:
   - IIM_ACCESS_TOKEN — a long random access password used to sign in to the PWA.
   - TAVILY_API_KEY — Tavily free API key.
   - VAPID_PUBLIC_KEY — public Web Push key (optional until Push is configured).
   - VAPID_PRIVATE_KEY — private Web Push key (optional until Push is configured).
   - VAPID_SUBJECT — contact URI, e.g. mailto:you@example.com.
8. Open the generated workers.dev URL and sign in with IIM_ACCESS_TOKEN.

### Cloudflare Workers Builds settings

- Repository: g5syzd8vwg-ai/Search
- Production branch: main
- Build command: npm install
- Deploy command: npm run deploy
- Disable preview deployments initially; the production D1 binding is configured for the main Worker.

Runtime secrets are configured on the deployed Worker under Settings → Variables and Secrets. If Workers Builds reports a D1 permission error, use the manual Wrangler deployment route or give the build API token D1 access.

### Manual Wrangler deployment

Install Node.js 20+, then run:

    npm install
    npx wrangler login
    npx wrangler d1 create iim-db
    # Copy the returned database_id into wrangler.jsonc
    npm run db:remote
    npx wrangler secret put IIM_ACCESS_TOKEN
    npx wrangler secret put TAVILY_API_KEY
    npx wrangler secret put VAPID_PUBLIC_KEY
    npx wrangler secret put VAPID_PRIVATE_KEY
    npx wrangler secret put VAPID_SUBJECT
    npm run deploy

To generate a VAPID key pair locally, run npm run generate:vapid and copy the printed values into Worker secrets. You may skip the VAPID secrets at first; the dashboard and search work without browser push until those secrets are configured. Do not publish or commit private keys.

## Usage controls

- One search request per hour across a rotating batch of up to five active topics; results are assigned locally using keyword overlap, domain filters and exclusions.
- Maximum 20 active topic profiles. Each batch of five is scanned hourly; topics are revisited every 1–4 hours depending on the number of active profiles.
- Monthly Tavily credit counter is stored in D1. Search automatically stops at 900 credits per month.
- Search is limited to the provider's recent-result window; the app deduplicates URLs per topic.
- AI analysis is disabled in the free edition. Relevance score and priority are calculated locally; this is not an LLM assessment.
- Push is sent as one summary notification per hourly scan when new results are found, to up to three registered browser devices.

## API and health

- GET /api/health — public health endpoint.
- Other API routes require the X-IIM-Token header.
- GET /api/topics, POST /api/topics, PUT /api/topics/:id, DELETE /api/topics/:id.
- GET /api/items, GET /api/export.
- POST /api/push/subscribe, POST /api/push/test.

## Limitations and cost safeguards

- “Free” means within the published free quotas of Cloudflare and Tavily. Providers may change their plans and limits; check the dashboards periodically.
- No paid plan or pay-as-you-go setting is required. Do not enable paid add-ons or add a payment method unless you explicitly choose to.
- When Tavily's monthly free allowance is reached, the worker pauses searching until the next monthly cycle. It does not intentionally purchase extra credits.
- One combined query can dilute relevance when many topics are configured. It is a cost-control compromise; results are filtered locally after search.
- Public-web search cannot cover the entire internet or pages hidden behind logins/paywalls.
- Push requires HTTPS, browser permission and valid VAPID keys. Push delivery may be limited by the browser/push provider and Cloudflare Free CPU limits.
- Local scoring is rule-based and can miss semantic matches or produce false positives. Review original sources before acting.
- This is a single-user MVP protected by a shared access token, not a multi-user identity platform.

## Version history

- 0.2.1-free — Cloudflare Workers + D1 + Tavily, rotating hourly topic batches, free quota guard, local scoring, optional browser push.
- 0.1.1 — original FastAPI/Render implementation retained in the repository history.
