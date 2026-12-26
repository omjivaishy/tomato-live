# Tomato Live

Order dispatch and live tracking backend.

- Live: https://tomato-live-gi56.onrender.com (API docs at `/docs`, tracking page at `/track`)
- Design, data model and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md)
- Test checklist: [TESTING.md](TESTING.md)

## Setup
Needs Node 22+, PostgreSQL 14+ and Redis.

    npm ci
    cp .env.example .env   # fill in the values
    npm run dev

API docs: `/docs`. Health check: `/health`.
Tests: `npm test` (writes to the database in `DATABASE_URL`, so use a local one, with `EVAL_ENABLED=true`).

Environment variables are listed in `.env.example`. `PAYMENT_WEBHOOK_SECRET` is required; `LLM_API_KEY` is optional.

## Test logins
| Role | Email | Password |
|---|---|---|
| Customer | `customer@tomato.test` | `tomato123` |
| Restaurant | `restaurant@tomato.test` | `tomato123` |
| Rider | `rider@tomato.test` | `tomato123` |
| Admin | `admin@tomato.test` | `tomato123` |

Sign in with `POST /api/auth/login`. These accounts are created at startup when `SEED_PASSWORD` is set.
The demo restaurant sits at latitude 0, longitude 0; for map demos use `scripts/demo.mjs`.

## Endpoints
| Endpoint | Who |
|---|---|
| `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/me` | anyone / signed in |
| `POST /api/orders` (`Idempotency-Key`), `GET /api/orders/:id`, `POST /api/orders/:id/status` | order participants |
| `GET /api/orders/:id/track` (SSE) | order participants |
| `POST /api/riders/:id/location`, `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept` | that rider |
| `GET /api/riders/:id/route` | that rider, admin |
| `POST /api/payments/webhook` (`X-Signature`) | payment provider |
| `POST /api/support/ask` | customer, admin |
| `GET /api/admin/delays`, `/surge`, `/riders/nearby` | admin |
| `POST /api/eval/actors` | only when `EVAL_ENABLED=true` |

Errors always look like `{ "error": { "code", "message", "details?" } }`.

## Scripts
Each takes the server URL and needs `WEBHOOK_SECRET` set and `EVAL_ENABLED=true` on the server.

- `scripts/smoke.mjs`: one order from payment to delivery.
- `scripts/demo.mjs`: prints a tracking link and drives a rider.
- `scripts/simulate.mjs`: 200 orders, 100 moving riders (`ORDERS`, `RIDERS`, `SECONDS` change this).
- `sh scripts/check-secrets.sh`: scans the Git history.
- `scripts/checklist.mjs`: PASS or FAIL for each graded area.

## Orders
`POST /api/orders` (customer, `Idempotency-Key` header): `restaurant_id`, `items: [{name, qty, price}]` (or `total`), optional `drop: {lat, lng}`.
`POST /api/orders/:id/status`: `{ "status": "ACCEPTED" }`. An order must be paid before it can be accepted.
Cancel: customer while PLACED, restaurant until ACCEPTED, admin until READY. Refunds are not handled.

## Live tracking
`GET /api/orders/:id/track` (SSE, `Authorization: Bearer <token>`), for people involved in the order.
Events: `snapshot` on connect, `status` on changes, `location` on each rider ping, `eta` every 15s. The stream closes when the order finishes.
ETA assumes 20 km/h, roads 1.3x the straight line and 15 minutes of cooking. A batched trip adds its other stops.
Demo: `WEBHOOK_SECRET=... node scripts/demo.mjs <url>` and open the printed link.

## Tracking page
`/track` shows the map, ETA, progress and a support chat. Demo links carry the token after `#`.
The browser asks the public OSRM demo server for road routes (non-commercial, no uptime guarantee) and draws
straight lines if it fails. The ETA is a straight-line estimate, not the road distance.

## AI support
`POST /api/support/ask`: `{ "question": "...", "order_id": "optional, else your latest" }`.
Tools: `get_order_status`, `get_delay_reason`. Gemini must call a tool before answering; delay reasons are decided by rules.
Without `LLM_API_KEY`, or if Gemini fails, a template answer built from the same data is returned (`source: "template"`).
Ops view of current delays: `GET /api/admin/delays`.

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

## Version history
| Version | What it added | Key decision |
|---|---|---|
| v1 | Fastify app, four roles with JWT, validation, one error format, `/docs`, eval actors | Passwords hashed with scrypt |
| v2 | Orders, idempotency, state machine, signed payment webhook | Orders must be paid before acceptance; repeated events are ignored |
| v3 | Location pings, nearest search, offline after 60s | Locations live only in Redis |
| v4 | BullMQ dispatch, offers, 30s timeout, capacity | Database locks and constraints prevent double assignment |
| v5 | SSE tracking, ETA, `/track` page | Token sent in a header, not the URL |
| v6 | Gemini support with tool calls, delay reasons | Rules decide the reason; template answer if the model fails |
| v7 | Load simulator, ARCHITECTURE.md, secret scan | Tested with 300 orders and 100 riders |
| v8 | Rate limiting | Per user, else per address |
| v9 | Batching 2 orders on one route | Only before the first pickup, nearby pickups and drops |
| v10 | Surge-aware assignment | Older orders first, wider radius |
| UI | Redesigned tracking page, chat assistant, road-following map | Roads from the public OSRM demo server |

All versions are done and tagged `v1` to `v10` (the UI came after `v10`).

## AI usage log
| Step | What Claude (AI) did | What the repository owner did |
|---|---|---|
| Planning | Proposed stack, architecture and version plan | Supplied the brief and chose the direction |
| v1 to v10 | Wrote the code, tests and scripts | Committed, deployed and ran the live checks |
| UI | Designed the tracking page, chat and road map | Ran the demo |
| Docs | Wrote README, ARCHITECTURE.md and TESTING.md | Committed them |
