# Krikbuzz Live

**[Open the public demo](https://krikbuzz-live-508a.onrender.com/)** · [Final verification](docs/FINAL_VERIFICATION.md) · [Challenge evidence](docs/REQUIREMENTS.md)

Krikbuzz Live is a mobile-first match centre for a simulated T20 between the Nagpur Strikers and Mumbai Blazers. Watch the live score and scorecard, replay missed deliveries, predict the next over, chat, and ask questions answered from the stored match. The public match ID is always `demo`.

## Match centre

- **Live cricket** includes both innings, scores, legal overs, run rate, batting and bowling scorecards, and durable ball history.
- **Fan accounts** can predict over totals, see live standings, and post moderated chat. Admin simulation requires an admin account.
- **Match AI** provides grounded Ask answers and asynchronous commentary and innings highlights when Groq capacity permits. The feed displays factual delivery text immediately and labels generated commentary separately.
- **Mobile features** include an installable PWA, saved match data for offline viewing, browser speech-to-text for Ask, and optional wicket alerts.

[![Desktop live match centre](docs/screenshots/final/live-desktop.png)](docs/screenshots/final/live-desktop.png)

[![Mobile prediction screen](docs/screenshots/final/prediction-mobile.png)](docs/screenshots/final/prediction-mobile.png)

Both screenshots are from the public deployment. [More public screenshots and device evidence](docs/FINAL_VERIFICATION.md#public-screenshots)

## Architecture and stack

React, TypeScript, Vite and a service worker power the frontend. The backend uses Node.js, Express, `ws`, Prisma and PostgreSQL. Redis Pub/Sub is optional. Groq handles structured inference, and browser Web Push uses VAPID. Vitest and Playwright cover the backend and browser flows.

```mermaid
flowchart LR
    Fan[React and installed PWA] <-->|HTTPS and WSS| API[Express API and WebSocket hub]
    API <-->|Reads and transactions| DB[(PostgreSQL)]
    Sim[Automatic simulator] -->|Commit ball, score and prediction settlement| DB
    Sim -->|Publish after commit| API
    API <-->|Optional Pub/Sub| Redis[(Redis)]
    Redis <--> Peer[Peer API and WebSocket hub]
    DB -->|Durable jobs| Workers[AI and push workers]
    Workers <-->|Structured inference| Groq[Groq]
    Workers -->|Wicket notification| Push[Browser push services]
    API <-->|Intent and moderation| Groq
```

PostgreSQL is authoritative across restarts. Realtime publishes a ball after its transaction commits. AI generation and push delivery run outside the live ball transaction. [Architecture details](docs/ARCHITECTURE.md)

## Local setup

Use Git, npm 10+, and Node.js 22.18+ on the 22.x line or Node.js 24.x. CI and Render use Node.js **22.23.1**. Use a separate development PostgreSQL database. With Neon, use matching pooled runtime and direct migration URLs from the same database and keep the supplied TLS settings.

```powershell
git clone https://github.com/Kuldeep-Katre2693/krikbuzz-live.git
cd krikbuzz-live
npm.cmd ci --include=dev
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Fill in the database URLs and a random `JWT_SECRET` of at least 32 bytes in the ignored root `.env`. Then run the migrations and start development:

```powershell
npm.cmd run db:migrate
npm.cmd run dev
```

Open `http://localhost:5173` or the URL printed by Vite. The API defaults to `http://localhost:3000`. Server startup creates the `demo` match and its fictional rosters idempotently. To provision a development admin, add `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `ADMIN_NAME` privately and run `npm.cmd run db:seed`. It creates or updates that specific email's admin account and password. Public signup always creates a fan.

### Environment reference

| Variables | Purpose |
| --- | --- |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | Runtime database connection and direct migration connection. With one local direct URL, use it for both. |
| `JWT_SECRET` | Required server-side signing secret. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Optional one-shot admin seed inputs. |
| `PORT`, `NODE_ENV`, `TRUST_PROXY_HOPS`, `DATABASE_POOL_MAX` | Listener and runtime settings. Local defaults include port 3000 and zero trusted proxy hops. |
| `SIMULATOR_ENABLED`, `SIMULATOR_INTERVAL_MS` | Default automatic simulation and 2300 ms interval. Production uses 2000 ms. |
| `GROQ_API_KEY`, `AI_MODEL`, `AI_MODERATION_MODEL`, `AI_REQUEST_TIMEOUT_MS` | Server-only Groq access, model selection and request timeout. |
| `AI_WORKER_ENABLED`, `AI_CONCURRENCY`, `AI_REQUESTS_PER_MINUTE`, `AI_REQUESTS_PER_DAY` | Background worker and shared AI limits. |
| `AI_COMMENTARY_REQUESTS_PER_DAY`, `AI_SUMMARY_REQUESTS_PER_DAY`, `AI_ASK_REQUESTS_PER_DAY`, `AI_MODERATION_REQUESTS_PER_DAY` | Per-feature rolling daily limits. |
| `REDIS_URL`, `REDIS_CHANNEL_NAMESPACE` | Optional broker URL and deployment namespace. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional Web Push configuration. Supply all three together. |

Use the [environment template](.env.example) and [full deployment reference](docs/DEPLOYMENT.md#environment-variables). Keep secret values in local ignored configuration or the hosting dashboard.

## API endpoint summary

Use `Authorization: Bearer <token>` for protected routes. Substitute `demo` for `:id`. [Challenge contracts](docs/REQUIREMENTS.md#api-contract)

| Method and path | Access and purpose |
| --- | --- |
| `GET /api/health`, `GET /api/realtime` | Public liveness and realtime transport status. Health returns exactly `{"status":"ok"}`. |
| `POST /api/auth/signup`, `POST /api/auth/login` | Create a fan account or sign in. Both return `{token,user}` on success. |
| `GET /api/auth/me` | Authenticated current account. |
| `GET /api/matches`, `GET /api/matches/:id/scorecard` | Public match snapshot and detailed scorecard. |
| `GET /api/matches/:id/balls?since=<seq>` | Public ordered deliveries after the cursor. Use `limit` (1–100) and optional `before` for bounded history. |
| `GET /api/matches/:id/prediction-window`, `GET /api/matches/:id/leaderboard` | Public eligible over and current standings. |
| `POST /api/matches/:id/predictions`, `GET /api/matches/:id/predictions/me` | Fan pick submission and personal history. Picks lock on the first delivery of the over, even if it is an extra. |
| `GET /api/matches/:id/chat`, `POST /api/matches/:id/chat` | Public paginated history and fan submission. |
| `GET /api/matches/:id/ai`, `POST /api/matches/:id/ask` | Public generated content snapshot and authenticated fan Ask. |
| `GET`, `PUT`, `DELETE /api/matches/:id/notifications`, `POST /api/matches/:id/notifications/status` | Fan wicket alert configuration, subscription and ownership-scoped status. |
| `POST /api/matches/:id/simulate` | Admin-only generation of a single delivery. |

### Predictions and leaderboard

Send `{"innings":1,"over":8,"bucket":"6-10"}` to the prediction endpoint as a fan. The prediction window identifies the eligible over and cycle. Include its `cycleId` to reject a stale pick after rollover. Exact picks earn 10 points, adjacent buckets 3 and the remaining combination 0.

| Predicted / actual | 0–5 | 6–10 | 11+ |
| --- | ---: | ---: | ---: |
| 0–5 | 10 | 3 | 0 |
| 6–10 | 3 | 10 | 3 |
| 11+ | 0 | 3 | 10 |

### Live WebSocket feed

Connect to `wss://krikbuzz-live-508a.onrender.com/ws?matchId=demo&since=<seq>&ready=1` or to `ws://localhost:3000/ws` with the same query parameters. Start with the sequence from a REST snapshot. Persist the last applied ball sequence and use it on reconnect. The server streams ordered replay before live balls. With `ready=1` it sends a `ready` event at the caught-up cursor. Only messages with `type: "ball"` advance the cursor. The frontend uses a single socket and jittered reconnect backoff.

### Fan chat

The API allows five submission attempts per fan per ten seconds. It returns HTTP 422 for text rejected by moderation, 429 with a retry delay for local rate limiting, and 503 when moderation is unavailable. Only approved text becomes visible in history and realtime.

### Match AI

Provide the server-side `GROQ_API_KEY` and use a model with strict structured output, such as the default `openai/gpt-oss-20b`. Without available inference, the live feed and predictions still work. Ask uses the model to classify intent and the backend calculates facts from stored deliveries. Commentary and summaries use durable asynchronous jobs. The four public Ask and moderation checks passed. For an evaluation window, the proposed allocations are **40 Ask / 45 moderation / 10 commentary / 5 summaries** per rolling day. The proposal has been validated locally and has not been applied to Render. [AI verification and rollout](docs/FINAL_VERIFICATION.md#phase-11c2-ai-availability) · [Groq limits](https://console.groq.com/docs/rate-limits)

## Test and build

Set `TEST_DATABASE_URL` and `TEST_DATABASE_URL_UNPOOLED` to a disposable migrated PostgreSQL database with schema creation privileges. Set `WEB_E2E_DATABASE_URL` separately for browser integration and `PRODUCTION_SMOKE_DATABASE_URL` to a fresh migrated **local** database for production smoke. Use Playwright Chromium or set `PLAYWRIGHT_EXECUTABLE_PATH` to an installed compatible browser. For a clean checkout, run the build before the compiled production smoke suite.

```powershell
npx.cmd playwright install chromium
npm.cmd run typecheck
npm.cmd run test
npm.cmd run test:web
npm.cmd run test:e2e
npm.cmd run build
npm.cmd run test:production
npm.cmd run lint
npm.cmd run prisma:validate
npm.cmd audit
git diff --check
```

Browser integration writes fixture screenshots under `docs/screenshots`. The test suites use deterministic provider fixtures and isolated databases. The compiled API serves the built web app with `npm.cmd run start:production`.

## Deployment and Redis

The public service runs on one Render Free Node instance with Neon PostgreSQL. Follow the [deployment guide](docs/DEPLOYMENT.md) for the manual migration and deployment sequence. Render uses `npm run build:production` (locked install, build and production pruning), `node apps/api/dist/server.js`, and `/api/health`. The public service leaves `REDIS_URL` unset.

For Redis reproduction, use the [GitHub Actions integration workflow](.github/workflows/redis-integration.yml), or run the [two-instance fixture](docs/SCALING.md#reproduce-the-integration-test) with disposable PostgreSQL and Redis. It runs two compiled backend processes with a shared database and a shared Redis namespace, then restarts the broker to test recovery.

## Load verification

| Public internet measurement | Initial acceptance | Corrective run at 2000 ms |
| --- | ---: | ---: |
| Concurrent viewers × consecutive balls | 50 × 20 | 50 × 20 |
| Deliveries | 1,000 / 1,000 | 1,000 / 1,000 |
| Missing / duplicate / out of order | 0 / 0 / 0 | 0 / 0 / 0 |
| Reconnects | 10 / 10 | 10 / 10 |
| Replayed messages | 30 / 30 | 30 / 30 |
| Maximum publication-to-receipt upper bound | 217.40 ms | 544.95 ms |
| Maximum commit acknowledgement interval | **3,082.26 ms (failed)** | **2,178.07 ms (passed)** |

The corrective sample covered 19 consecutive intervals. The quieter isolated Windows run covered 232 deliveries with a 2,163.99 ms maximum commit interval. The first isolated long run had two stalls above three seconds under concurrent suite activity. The Linux Redis workflow exercised two processes on isolated services. [Initial public JSON](docs/benchmarks/phase-11c-public-ws.json) · [Corrective public JSON](docs/benchmarks/phase-11c1-public-ws.json) · [Local cadence and CI evidence](docs/benchmarks/phase-11c1-cadence.md) · [Earlier isolated measurements](docs/benchmarks/earlier-verification.md)

## Known limitations

- Render Free can spin down after inactivity. Starting again can take time and simulator stalls remain possible.
- Groq Free limits and a shared cooldown can pause Ask, moderation, commentary and summaries. Per-ball generated commentary is incomplete. Factual delivery text remains visible, and chat fails closed when moderation is unavailable.
- Public verification used one service instance. Redis scaling and recovery were verified in isolated CI. The [100,000-viewer design analysis](docs/SCALING.md#capacity-beyond-two-backends) is a capacity plan and has no such load-test result.
- Speech, install, and wicket alerts depend on browser, OS and permissions. A reported first mobile launch failure remains unexplained. Installed Windows Chrome launch and offline recovery passed.

## Documentation

[Requirements and evidence](docs/REQUIREMENTS.md) · [Final verification](docs/FINAL_VERIFICATION.md) · [Security audit](docs/SECURITY.md) · [Architecture](docs/ARCHITECTURE.md) · [Deployment](docs/DEPLOYMENT.md) · [Scaling](docs/SCALING.md) · [PWA](docs/PWA.md) · [Voice](docs/VOICE.md) · [Wicket notifications](docs/NOTIFICATIONS.md)
