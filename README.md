# Tomato Live

Order dispatch and live tracking backend.

- Live: https://tomato-live-gi56.onrender.com (API docs at `/docs`, tracking page at `/track`)
- Design, data model and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md)

## Setup
Needs Node 22+, PostgreSQL 14+ and Redis.

    npm ci
    cp .env.example .env   # fill in the values
    npm run dev

API docs: `/docs`. Health check: `/health`.
Tests: `npm test` (writes to the database in `DATABASE_URL`, so use a local one, with `EVAL_ENABLED=true`).

Environment variables are listed in `.env.example`. `PAYMENT_WEBHOOK_SECRET` is required; `LLM_API_KEY` is optional.

## Scripts
Each takes the server URL and needs `WEBHOOK_SECRET` set and `EVAL_ENABLED=true` on the server.

- `scripts/smoke.mjs`: one order from payment to delivery.
- `scripts/demo.mjs`: prints a tracking link and drives a rider.
- `scripts/simulate.mjs`: 200 orders, 100 moving riders (`ORDERS`, `RIDERS`, `SECONDS` change this).
- `sh scripts/check-secrets.sh`: scans the Git history.

## Batching
A ready order goes first to a rider already heading to a pickup within 1 km, if the drops are within 2 km of each other.
Otherwise the nearest idle rider, then any rider with a free slot. `GET /api/riders/:id/route` shows the stops in order.
Check: `WEBHOOK_SECRET=... node scripts/batch.mjs <url>`.

## Surge
An area (2 km around a restaurant) is in surge when at least 3 ready orders wait and they outnumber the free rider slots within 5 km.
Then older orders go first, the rider radius grows to 8 km and batching allows 1.5 km between pickups and 3 km between drops.
Ops view: `GET /api/admin/surge`. Check: `WEBHOOK_SECRET=... node scripts/surge.mjs <url>`.

## Rate limits
Per minute, per signed-in user (otherwise per client address): login and register 20, AI support 20, location pings 60,
payment webhook 3000, everything else 1200. `/health` and the eval hook are not limited. Over the limit: `429 RATE_LIMITED`.

## Orders
`POST /api/orders` (customer, `Idempotency-Key` header): `restaurant_id`, `items: [{name, qty, price}]` (or `total`), optional `drop: {lat, lng}`.
`POST /api/orders/:id/status`: `{ "status": "ACCEPTED" }`. An order must be paid before it can be accepted.
Cancel: customer while PLACED, restaurant until ACCEPTED, admin until READY. Refunds are not handled.

## Live tracking
`GET /api/orders/:id/track` (SSE, `Authorization: Bearer <token>`), for people involved in the order.
Events: `snapshot` on connect, `status` on changes, `location` on each rider ping, `eta` every 15s. The stream closes when the order finishes.
ETA assumes 20 km/h, roads 1.3x the straight line and 15 minutes of cooking. A batched trip adds its other stops.
Demo: `WEBHOOK_SECRET=... node scripts/demo.mjs <url>` and open the printed link.

## AI support
`POST /api/support/ask`: `{ "question": "...", "order_id": "optional, else your latest" }`.
Tools: `get_order_status`, `get_delay_reason`. Gemini must call a tool before answering; delay reasons are decided by rules.
Without `LLM_API_KEY`, or if Gemini fails, a template answer built from the same data is returned (`source: "template"`).
Ops view of current delays: `GET /api/admin/delays`.

## Test logins
Created at startup when `SEED_PASSWORD` is set: `customer@`, `restaurant@`, `rider@`, `admin@tomato.test`.
Password: `tomato123`.

## Feature status
| Version | Feature | Status |
|---|---|---|
| v1 | Auth, roles, errors, docs, eval actors | Done |
| v2 | Orders, idempotency, state machine, payment webhook | Done |
| v3 | Rider locations, nearest search, offline after 60s | Done |
| v4 | Queue-driven dispatch, offers, 30s timeout, capacity | Done |
| v5 | Live tracking (SSE), ETA, `/track` page | Done |
| v6 | AI support with tool calls, delay reasons | Done |
| v7 | Simulator, architecture notes, secret scan | Done |
| v8 | Rate limiting | Done |
| v9 | Batching 2 orders on one route | Done |
| v10 | Surge-aware assignment | Done |

## AI usage log
- v1: Claude generated the project foundation and tests.
- v2: Claude generated orders, payments and their tests.
- v3: Claude generated rider locations and their tests.
- v4: Claude generated dispatch and its race tests.
- v5: Claude generated live tracking, the tracking page and their tests.
- v6: Claude generated AI support and its tests.
- v7: Claude generated the simulator, secret scan, ARCHITECTURE.md and README updates.
- v8: Claude generated rate limiting and its tests.
- v9: Claude generated order batching and its tests.
- v10: Claude generated surge-aware assignment and its tests.
- Deployment and live checks were run by the repository owner.
