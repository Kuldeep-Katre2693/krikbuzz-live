# Krikbuzz Live

Krikbuzz Live is a real-time cricket match centre being built for a full-stack developer evaluation. The Express API serves authentication, live demo match data, predictions, and standings. The React development page shows feed status and lets fans sign in, predict, and see the leaderboard.

React and Vite use a relative `/api/health` URL, proxied to Express in development. The shared TypeScript workspace defines the health and auth contracts. Express uses Prisma and Neon PostgreSQL for accounts.

## Prerequisites

- Node.js 22.18+ on the 22.x line, or Node.js 24.x
- npm 10 or later and Git
- PowerShell and VS Code for the Windows development workflow
- A Neon PostgreSQL development branch

## Setup on Windows

```powershell
npm.cmd install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Open **Connect** in the Neon Console and select the development branch, database, and role. In the root `.env`, set `DATABASE_URL` to the pooled string and `DATABASE_URL_UNPOOLED` to the direct string for the same database. Keep the TLS options supplied by Neon. Prisma 7 reads the direct URL from its CLI config and falls back to `DATABASE_URL` if the direct entry is blank. If you have only one URL, use a direct connection for migrations. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)

Set `JWT_SECRET` to a securely generated random secret of at least 32 bytes. The server checks it at startup. `PORT` defaults to 3000. AI settings are reserved for later phases.

## Database setup

Run this from the repository root after configuring the development branch:

```powershell
npm.cmd run db:migrate
```

The migrations add users, cricket match data, and predictions. API startup creates the `demo` match with two fictional eleven-player rosters, Nagpur Strikers and Mumbai Blazers. Use `npm.cmd run db:seed` after setting `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_NAME` in the server environment. The command creates or updates that email as an admin, including its password. Use a separate account for administrative work.

## Authentication

| Endpoint | Request | Success |
| --- | --- | --- |
| `POST /api/auth/signup` | JSON with `email`, `password`, `name` | 201 with `{token,user}`; signup creates a fan |
| `POST /api/auth/login` | JSON with `email`, `password` | 200 with `{token,user}` |
| `GET /api/auth/me` | `Authorization: Bearer <token>` | 200 with the current public user |

The public user has `id`, `email`, `name`, and `role`. Email matching trims whitespace and lowercases the address. Passwords must have at least 8 characters and at most 72 UTF-8 bytes. JWTs expire after one hour. The API checks the current role in PostgreSQL before authorizing a request. Users must sign in again after a role change.

## Demo match

| Endpoint | Success |
| --- | --- |
| `GET /api/matches` | Public. HTTP 200 with `{matches:[...]}`, including teams, status, cycle, innings, score, target, and latest sequence |
| `GET /api/matches/:id/balls?since=<seq>` | Public. HTTP 200 with `{balls:[...]}` containing every ball after the cursor in ascending sequence order. The cursor defaults to 0 |
| `POST /api/matches/:id/simulate` | Admin Bearer token required. HTTP 201 with `{ball:{...}}` for one server-generated delivery. Send an empty body |

Malformed replay cursors return 400. Unknown matches return 404. Manual simulation returns 401 without valid authentication and 403 for authenticated fans.

The scheduled simulator starts after API initialization when `SIMULATOR_ENABLED=true`, which is the default. `SIMULATOR_INTERVAL_MS` defaults to 2300 and accepts integers from 1 through 3000. Set `SIMULATOR_ENABLED=false` to run in manual mode. PostgreSQL commits the delivery, score, and next sequence together. The persisted schedule coordinates automatic simulation across API processes.

Wides and no-balls add runs and preserve the legal-ball count. That count determines over display and run rate. Each cycle has a first innings and a chase, with a 20-over and 10-wicket limit per innings. The chase can finish early by reaching the first innings score plus one. The following delivery starts a new cycle. The public match stays `demo` and sequences increase across cycles and API restarts. See [architecture](docs/ARCHITECTURE.md).

## Predictions and leaderboard

| Endpoint | Access and success response |
| --- | --- |
| `GET /api/matches/demo/prediction-window` | Public, 200 with the current `cycleId`, `asOfBallSeq`, and `target` or `null`. The `upcomingCycle` field contains the reserved cycle's opener when available |
| `POST /api/matches/demo/predictions` | Fan Bearer token, 201 with `{prediction}` |
| `GET /api/matches/demo/predictions/me` | Fan Bearer token, 200 with `{predictions:[...]}` containing up to 40 recent entries |
| `GET /api/matches/demo/leaderboard` | Public, 200 with `{matchId,asOfBallSeq,leaderboard:[...]}` |

Read the window, then send its target with the predicted runs bucket. The example includes the optional cycle guard. Legacy requests can send only `innings`, `over`, and `bucket`.

```http
POST /api/matches/demo/predictions
Authorization: Bearer <fan-token>
Content-Type: application/json

{"innings":1,"over":8,"bucket":"6-10","cycleId":"<cycle-id-from-window>"}
```

```json
{"prediction":{"id":"prediction-id","cycleId":"cycle-id","innings":1,"over":8,"bucket":"6-10","status":"PENDING","actualBucket":null,"actualRuns":null,"points":0,"createdAt":"2026-12-22T09:00:00.000Z","settledAt":null}}
```

```json
{"matchId":"demo","asOfBallSeq":46,"leaderboard":[{"userId":"fan-id","name":"Asha","rank":1,"totalPoints":10,"settledPredictions":1,"exactPredictions":1}]}
```

Prediction overs and `Ball.over` are numbered 1 through 20. Over 8 starts after 42 legal deliveries. A prediction closes at the first committed delivery, including a wide or no-ball. While an over is being played, the next over is eligible. Between innings, the chase opener is eligible until its first delivery. Invalid details or an unreachable target return 400, authentication failures return 401, an unauthorized role returns 403, unknown matches return 404, and duplicates, locked overs and stale cycle guards return 409.

At the end of the first innings the server reserves the next cycle and opens predictions for its first over. This window stays open through the chase and closes on the first delivery of the new cycle. Use the `cycleId` from `upcomingCycle` when submitting its opener. A submission that omits `cycleId` applies only to the current cycle.

```json
{"matchId":"demo","asOfBallSeq":121,"cycleId":"current-cycle-id","target":{"innings":2,"over":1},"upcomingCycle":{"cycleId":"next-cycle-id","target":{"innings":1,"over":1}}}
```

| Predicted / actual | 0–5 | 6–10 | 11+ |
| --- | ---: | ---: | ---: |
| 0–5 | 10 | 3 | 0 |
| 6–10 | 3 | 10 | 3 |
| 11+ | 0 | 3 | 10 |

PostgreSQL locks the same match row for submission and ball generation. Each over settles with all runs and extras from its committed deliveries. A final partial over settles on innings completion, and eligible overs skipped by an early finish are cancelled. Ball, score, settlement, and sequence commit together, so reopening the API preserves pending entries and standings. The public leaderboard includes zero-point settled fans and adds points across demo cycles. It sorts by descending total points, descending exact picks, then ascending user ID. See [prediction architecture](docs/ARCHITECTURE.md#predictions-and-leaderboard).

## Live WebSocket feed

Connect to `ws://localhost:3000/ws?matchId=demo&since=0`. The endpoint is public and sends each ball as an individual JSON message with top-level `type: "ball"` and `seq`. The representation matches REST history. Omitted `since` defaults to 0. An invalid subscription is rejected with HTTP 400, an unknown path or match with 404, and a cursor beyond the latest committed sequence with 409.

Reconnect with the last ball the client processed. The hub catches up from PostgreSQL before sending live balls. It pings clients every 30 seconds and terminates a client whose pending output would exceed 1 MiB. The browser hook reconnects with jittered backoff and requests replay if it detects a gap. Vite proxies `/ws` to the same API that serves `/api`.

The subscription also delivers `prediction-window` and `leaderboard` events with the corresponding REST snapshot fields plus `type`. Their `asOfBallSeq` identifies the snapshot revision. The replay cursor advances only on `ball` events. Fetch the window and leaderboard from REST upon reconnect to recover missed updates.

With the API running, try the endpoint using Node's native WebSocket client. Replace `since=0` with a sequence previously received to verify reconnect replay.

```powershell
node -e 'const s=new WebSocket(''ws://localhost:3000/ws?matchId=demo&since=0'');s.onmessage=e=>console.log(e.data)'
```

### Load verification

The default run connects 50 clients to an automatically running API, observes 20 live balls, and reconnects 10 clients. The script exits nonzero for missing, duplicate, or out-of-order deliveries, incomplete replay, or latency above the threshold. No admin credentials are required.

```powershell
npm.cmd run test:load:ws -- --url ws://127.0.0.1:3000/ws --match demo --clients 50 --balls 20 --reconnect 10 --connect-timeout 8000 --latency-threshold 1000
```

For monotonic post-commit timing, set `WS_LOAD_DATABASE_URL` to a migrated, disposable PostgreSQL database and run `npm.cmd run test:load:ws -- --embedded`. This starts the API routes, simulator, and WebSocket hub in the benchmark process on an ephemeral loopback port. It measures from the post-commit publication callback to client receipt. External mode uses the persisted transaction-start `createdAt` as a conservative upper bound on commit-to-receipt latency when the database and client wall clocks agree. Fan-out arrival spread and reconnect-to-replay completion have separate metrics.

Use a fresh migrated disposable schema with `npm.cmd run test:load:ws -- --embedded --prediction-fans 15` to run the same 50-client check with concurrent authenticated prediction submissions and duplicate retries. This workload uses one run per legal delivery so the second over has a verifiable six-run result. It checks the leaderboard against the expected ranks and reports cadence, live latency, and time spent in the settlement queries.

Original Phase 5 measurements at the previous 2500 ms default.

| Database and workload | Live latency median / p95 / max (ms) | Simulator interval min / median / max (ms) |
| --- | ---: | ---: |
| Local PostgreSQL, feed only | 5.29 / 17.36 / 20.41 | 2496.67 / 2508.91 / 2519.48 |
| Local PostgreSQL, 15 fans predicting | 5.01 / 15.89 / 23.24 | 2496.09 / 2506.96 / 2514.37 |
| Isolated Neon, feed only | 4.80 / 17.33 / 21.12 | 2435.54 / 2514.34 / 2805.89 |
| Isolated Neon, 15 fans predicting | 4.95 / 13.77 / 18.93 | 2394.19 / 2513.36 / 3061.59 |

Each run delivered 1,000 expected ball messages with zero missing, duplicate, or out-of-order deliveries. All 10 reconnecting clients recovered their 30 missed deliveries in each run. Both prediction runs accepted 15 picks, rejected 15 duplicates, and delivered the expected leaderboard to all 50 clients. Submission bursts took 499.68 ms locally and 1651.35 ms on Neon. Settlement queries took 12.44 ms locally and 117.48 ms on Neon, measured inside the delivery transaction before commit.

The stabilization run on isolated Neon at the 2300 ms default measured 19 intervals. They ranged from **2060.91 to 2712.07 ms**, with a 2317.29 ms median and zero intervals above 3000 ms. Live WebSocket latency was 4.93 ms median, 13.24 ms p95, and 17.72 ms maximum. The run delivered all 1,000 balls with zero anomalies and recovered all 30 missed balls across 10 reconnects. It accepted 15 picks and rejected 15 duplicate submissions in 1520.52 ms. Settlement queries took 262.73 ms, and all 50 clients received the correct standings.

A separate automatic rollover check on the disposable Neon fixture measured 2093.34 ms from the end of innings one to the chase opener and 2485.01 ms from the end of the chase to the new cycle's opener. It accepted an opener prediction before rollover and verified the reserved cycle ID and contiguous ball sequence after activation.

## Development

```powershell
npm.cmd run dev
```

Open the URL Vite prints, normally `http://localhost:5173`. The Express health endpoint is `http://localhost:3000/api/health` with the default port. On systems where PowerShell permits the npm wrapper, `npm` also works.

## Verification and build

```powershell
npm.cmd run typecheck
npm.cmd run test
npm.cmd run build
npm.cmd run lint
npm.cmd run prisma:validate
```

To include the live PostgreSQL tests, set `TEST_DATABASE_URL` to a migrated test database and run `npm.cmd run test`. If you use a pooled URL for test requests, set `TEST_DATABASE_URL_UNPOOLED` to the direct URL for the same database. The database role needs permission to create schemas. The auth suite cleans up its fixture accounts. The match, WebSocket, and prediction suites apply migrations in fresh test schemas and remove them after the run. Unit and in-memory API tests run without a database URL.

Phase 5 stabilization passed 120 tests on isolated Neon with zero skips. Typecheck, build, lint, Prisma validation, and `git diff --check` passed. The Phase 5 migration was applied to the configured Neon development database with Prisma Migrate. The development migration history shows all three migrations applied and the schema diff is empty.

The build produces compiled JavaScript for the API and shared package and static files in `apps/web/dist`. Run `npm.cmd run start -w @krikbuzz/api` to start the compiled API. Serve the web assets with a host that routes `/api` to Express.

## Repository structure

- `apps/api/` holds Express, the simulator, automated tests, and Prisma configuration.
- `apps/web/` holds the Vite development page and typed prediction and feed integrations.
- `packages/shared/` holds the shared API contracts.
- `docs/` holds the [challenge requirements](docs/REQUIREMENTS.md), [architecture](docs/ARCHITECTURE.md), and [implementation plan](docs/IMPLEMENTATION_PLAN.md).
- `AGENTS.md` records permanent project rules.

## Status and roadmap

Phase 5 adds persistent predictions, transactional settlement, and live standings to the simulator and replay feed. Phase 6 covers fan chat and moderation.
