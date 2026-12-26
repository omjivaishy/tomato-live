# Architecture

One Node.js (TypeScript, Fastify) deployable with separate modules. PostgreSQL is the source of truth.
Redis holds rider locations, the dispatch queue and live messages.

```mermaid
flowchart LR
  C[Customer / Restaurant / Rider] -->|REST + JWT| API
  P[Payment provider] -->|signed webhook| API
  API --> PG[(PostgreSQL)]
  API -->|pings: GEOADD + PUBLISH| R[(Redis)]
  API -->|order READY| Q[BullMQ queue]
  Q --> W[Dispatch worker]
  W --> PG
  W --> R
  R -->|Pub/Sub| SSE[SSE tracking] --> C
  API -->|tool calls| LLM[Gemini]
```

## Modules (`src/modules`)
`auth`, `orders` (state machine, idempotency), `payments`, `riders` (locations), `dispatch`, `tracking`, `support`, `eval`.

## Data model

```mermaid
erDiagram
  users ||--o| riders : is
  users ||--o| restaurants : is
  users ||--o{ orders : places
  restaurants ||--o{ orders : receives
  riders |o--o{ orders : carries
  orders ||--o{ offers : has
  riders ||--o{ offers : receives
  orders ||--o{ order_events : logs
  orders ||--o{ payment_events : paid_by
  users ||--o{ idempotency_keys : uses
```

`riders.capacity` and `riders.load` carry a check constraint. Redis keys: `riders:geo` (positions) and `riders:seen` (last ping).

## Dispatch

```mermaid
sequenceDiagram
  participant API
  participant Q as Queue
  participant W as Worker
  participant DB as PostgreSQL
  API->>Q: order is READY (after commit)
  Q->>W: dispatch
  W->>DB: lock order, reserve rider slot, create offer
  W->>Q: expire in 30s
  Note over API,DB: Rider accepts: lock order, offer must still be open
  Q->>W: expire
  W->>DB: expire if still pending, free the slot
  W->>Q: dispatch again
```

Safety rules:
- A partial unique index allows one pending or accepted offer per order.
- A slot is reserved with `UPDATE ... SET load = load + 1 WHERE load < capacity`, plus a check constraint.
- Every transaction locks the order before the rider, and accept and expiry both re-check the offer under that lock.
- A sweeper every 2s recovers lost jobs and retries waiting orders.

## Batching
Candidates are ranked: batchable trip, idle, then other free slot; nearest first within a rank. Capacity is still reserved atomically.
The route is all pickups, then drops, nearest stop next. It is a simple rule, not an optimal route.

## Surge
Surge is computed at dispatch time from waiting orders and free slots, with nothing stored. Oldest first is approximate:
orders dispatched at the same moment can overtake each other. It never relaxes capacity or the one-offer rule.

## Trade-offs
| Choice | Gain | Cost |
|---|---|---|
| One deployable | Simple to run | API and worker share CPU |
| Capacity reserved in PostgreSQL | Correct under parallel dispatch | More database work than Redis locks |
| Locations only in Redis | Cheap writes | No location history; lost on restart until the next ping |
| SSE | Simple, plain HTTP | Server-to-client only |
| Straight-line ETA | No map API | Ignores roads and traffic |
| Rules decide delay reasons | No invented causes | Only the listed reasons |

## Tracking page
One static HTML file served by the app. It reads the SSE stream, asks the OSRM demo server for road geometry and
animates the rider along it. This sends route coordinates to a third party, which is acceptable for test data only.

## Known limits
- Riders are searched within 5 km of the restaurant, 8 km in a surge.
- An order waiting over 30 minutes is no longer retried.
- Cancelling a paid order does not refund it.
- The wording check on AI answers catches only false "delivered", "cancelled" and "picked up" claims.
- Rate limits are counted in Redis and are switched off while Redis is unreachable.
- The eval endpoint creates accounts for anyone while `EVAL_ENABLED=true`; turn it off outside testing.
- Free hosting tiers sleep when idle, and the free Redis does not persist data.
