# Tomato Live

Order dispatch and live tracking backend.

## Setup
Needs Node 22+, PostgreSQL 14+ and Redis.

    npm ci
    cp .env.example .env   # fill in the values
    npm run dev

API docs: `/docs`. Health check: `/health`.
Tests: `npm test` (writes to the database in `DATABASE_URL`, so use a local one, with `EVAL_ENABLED=true`).

## Test logins
Created at startup when `SEED_PASSWORD` is set: `customer@`, `restaurant@`, `rider@`, `admin@tomato.test`.
Password: _add your demo password here after deploying_.

## Feature status
| Version | Feature | Status |
|---|---|---|
| v1 | Auth, roles, errors, docs, eval actors | Done |
| v2-v7 | Orders, payments, locations, dispatch, tracking, AI, release | Planned |
| v8-v10 | Rate limiting, batching, surge | Planned |

## AI usage log
- v1: Claude generated the project foundation and tests.
