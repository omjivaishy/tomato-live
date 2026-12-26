# Tomato Live

Order dispatch and live tracking backend.

## Setup
Needs Node 22+, PostgreSQL 14+ and Redis.

    npm ci
    cp .env.example .env   # fill in the values
    npm run dev

API docs: `/docs`. Health check: `/health`.
Tests: `npm test` (writes to the database in `DATABASE_URL`, so use a local one, with `EVAL_ENABLED=true`).

## Orders
`POST /api/orders` (customer, `Idempotency-Key` header): `restaurant_id`, `items: [{name, qty, price}]` (or `total`), optional `drop: {lat, lng}`.
`POST /api/orders/:id/status`: `{ "status": "ACCEPTED" }`. An order must be paid before it can be accepted.
Cancel: customer while PLACED, restaurant until ACCEPTED, admin until READY. Refunds are not handled.

## Live tracking
`GET /api/orders/:id/track` (SSE, `Authorization: Bearer <token>`), for people involved in the order.
Events: `snapshot` on connect, `status` on changes, `location` on each rider ping, `eta` every 15s. The stream closes when the order finishes.
ETA assumes 20 km/h, roads 1.3x the straight line and 15 minutes of cooking. It ignores a rider's other orders.
Demo: `WEBHOOK_SECRET=... node scripts/demo.mjs <url>` and open the printed link.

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
| v6-v7 | AI, release | Planned |
| v8-v10 | Rate limiting, batching, surge | Planned |

## AI usage log
- v1: Claude generated the project foundation and tests.
- v2: Claude generated orders, payments and their tests.
- v3: Claude generated rider locations and their tests.
- v4: Claude generated dispatch and its race tests.
- v5: Claude generated live tracking, the tracking page and their tests.
