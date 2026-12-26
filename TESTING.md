# Test checklist

Set these first. Use the deployed secret, and do not commit it.

```bash
export WEBHOOK_SECRET=<secret from the brief>
export URL=https://tomato-live-gi56.onrender.com
```

## 1. Automated
- [ ] `npm run typecheck` and `npm test` (local database, `EVAL_ENABLED=true`): all pass.
- [ ] `node scripts/checklist.mjs $URL`: every line says PASS.

## 2. By area

| Area (points) | How to check | Expected |
|---|---|---|
| API and auth (10) | checklist script; open `/docs` | 401, 403, 400 in one error format |
| State machine, idempotency (15) | checklist script | Illegal moves 409; one order per key |
| Location store (10) | checklist script | Pings stored, nearest rider offered, silent riders skipped |
| Dispatch (20) | `ORDERS=300 node scripts/simulate.mjs $URL` | 300 delivered, `double_assignments: 0`, `overloads: 0`, `errors: {}` |
| Tracking and ETA (15) | `node scripts/demo.mjs $URL`, open the link | Rider follows roads, status changes, ETA updates |
| Payment webhook (10) | checklist script | Forged and old rejected; replay changes nothing |
| AI support (10) | Ask both chat buttons on `/track` | Answer matches the status on screen |
| Engineering (10) | Sections 1, 4 and 5 | All ticked |

## 3. Bonus
- [ ] Batching: `node scripts/batch.mjs $URL` ends with `batching test passed`.
- [ ] Surge: `ADMIN_PASSWORD=<demo password> node scripts/surge.mjs $URL` ends with `surge test passed`.
- [ ] Rate limiting: 25 wrong logins in a minute end in `429`.

## 4. Manual
- [ ] `/health`, `/docs` and `/track` open in an incognito window.
- [ ] All four test logins in the README work.
- [ ] `/track` looks right on a phone and a laptop.
- [ ] After closing the demo terminal, the page says the rider location is old.
- [ ] `GET /api/admin/delays` (admin token) lists delayed orders.

## 5. Submission
- [ ] Repo is public and was created after the brief unlocked.
- [ ] `sh scripts/check-secrets.sh` finds nothing.
- [ ] Render has `EVAL_ENABLED=true`, the brief's webhook secret and `LLM_API_KEY`.
- [ ] README, `.env.example` and ARCHITECTURE.md are up to date.
- [ ] Endpoint and AI tool names match the brief exactly.
