# Deploy Krikbuzz Live with a ₹0 budget

Phase 9A prepares one **Render Free Node.js Web Service**, **Neon Free PostgreSQL**, and the existing **Groq Free API**. Confirm each plan is Free before applying the Blueprint. Leave payment methods unset. If a dashboard asks for an upgrade or payment, pause setup.

```text
Browser ── HTTPS and WSS ── Render Free Web Service
                           Express + compiled Vite assets
                           REST API + /ws + simulator + AI worker
                                      │               │
                             Neon pooled URL         Groq Free
                                      │
Developer ── Prisma migrate deploy ── Neon direct URL
```

| Setting | Value |
| --- | --- |
| Blueprint | [render.yaml](../render.yaml) |
| Build context | Repository root. Leave Root Directory empty in the dashboard. |
| Service | Web Service, Node, Free, Singapore |
| Node | `22.23.1` |
| Build command | `npm run build:production` |
| Start command | `node apps/api/dist/server.js` |
| Health check path | `/api/health` |
| Auto-deploy | Off, so a push cannot deploy code before its migration |
| Public listener | `0.0.0.0`, using Render's `PORT` |

The build runs `npm ci --include=dev`, builds `packages/shared/dist`, generates the Prisma client and compiles the API, then builds `apps/web/dist` and prunes development dependencies. Express serves `apps/web/dist/index.html` and the assets for the same origin as REST and WebSockets. The runtime launches the compiled API directly. [Render Blueprint reference](https://render.com/docs/blueprint-spec) · [Render Node version selection](https://render.com/docs/node-version) · [Render WebSockets](https://render.com/docs/websocket)

## Prepare Neon and apply the migrations

1. In the Neon Console, use a dedicated Free project or an isolated branch intended for this public demo. Create an empty database such as `krikbuzz_demo` and select its owning role. A branch cloned from another environment may contain its data. Confirm the selected database is separate from development and test fixtures.
2. In **Connect**, select the demo branch, database and role. Copy the pooled connection string for Render’s `DATABASE_URL`. Turn off connection pooling in the dialog to copy the direct URL for local migrations. Both URLs should identify the same database and role. Keep Neon's TLS parameters. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)
3. In a fresh PowerShell window at the repository root, install from the lockfile and enter the **direct** URL at the hidden prompt. Check the target database and branch before proceeding.

```powershell
npm.cmd ci --include=dev
$env:NODE_ENV = 'production'
$env:DATABASE_URL_UNPOOLED = ([pscredential]::new('neon', (Read-Host 'Direct Neon demo URL' -AsSecureString))).GetNetworkCredential().Password
npm.cmd run db:migrate
npm.cmd exec -w @krikbuzz/api -- prisma migrate status
npm.cmd exec -w @krikbuzz/api -- prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
Remove-Item Env:DATABASE_URL_UNPOOLED, Env:NODE_ENV
```

Continue only when deploy and status succeed and diff exits 0. The Phase 9D migration `20261223210000_reserve_ai_feature_quota` adds feature accounting to the existing quota table and preserves the request history and cooldown. Apply it before manually deploying Phase 9D. Re-running deploy applies only pending migrations. In production mode the Prisma CLI requires `DATABASE_URL_UNPOOLED` for database commands. Run migrations from your machine before each release carrying a schema change. Render's pre-deploy command is available on paid web services. [Render pre-deploy availability](https://render.com/docs/blueprint-spec#predeploycommand) · [Prisma migrate deploy](https://www.prisma.io/docs/orm/reference/prisma-cli-reference#migrate-deploy)

## Create the Render Free service

1. Make the Phase 9A revision available on the branch Render will read. In Render, choose **New → Blueprint**, connect the repository, and select the branch containing `render.yaml`.
2. Review the plan preview. It should show one Node **Web Service** on the **Free** compute plan in Singapore. The Blueprint uses the repository root, the commands above, and the `/api/health` health check.
3. Enter the pooled Neon `DATABASE_URL` and the existing Free `GROQ_API_KEY` through the Blueprint’s secret prompts. Render generates `JWT_SECRET`; keep the generated value stable across deploys. If entering variables on an existing service, use **Environment** in the service dashboard.
4. Apply the Blueprint after the migration checks succeed. Watch the first build and startup in **Events** and **Logs**. Open the `onrender.com` URL attached to the service once the health check passes. For subsequent releases, migrate first when needed, then choose **Manual Deploy**.

If using the dashboard without a Blueprint, create a **New → Web Service**. Set the values in the settings table, add the environment variables below and generate a random 32-byte `JWT_SECRET` using a trusted local generator or password manager. Check the plan and disable auto-deploy. [Render first deploy](https://render.com/docs/your-first-deploy) · [Blueprint secret values](https://render.com/docs/blueprint-spec#generating-random-secrets)

## Environment variables

Wicket Web Push uses the optional `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` variables. Keep the private key in Render's Environment settings. Set all three only after applying migration `20261224160000_wicket_web_push` and verifying migration status and schema drift. Leaving the values unset keeps wicket alerts disabled. See the [key-generation and verification instructions](NOTIFICATIONS.md).

| Name | Where to set it | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Render secret | Required pooled runtime connection. |
| `DATABASE_URL_UNPOOLED` | Developer's migration shell | Required direct connection for production migration and schema checks. |
| `JWT_SECRET` | Render secret | Required random signing secret of at least 32 bytes. Keep the same value across restarts. |
| `GROQ_API_KEY` | Render secret | Required for generated commentary, highlights, Ask and chat moderation. Scores and predictions work with this absent. |
| `NODE_ENV` | Blueprint and production migration shell | Use `production`. The server and CLI then use injected environment values. |
| `NODE_VERSION` | Blueprint | Render Node runtime selection. |
| `PORT` | Render automatic | Web listener port. Local default is `3000`. |
| `DATABASE_POOL_MAX` | Optional, Blueprint sets `6` | Main PostgreSQL pool size, allowed range 2–20. The simulator keeps a separate pool of one. |
| `TRUST_PROXY_HOPS` | Blueprint sets `1` | Trusts the nearest Render ingress hop for client IP. Leave at `0` for direct local runs. Recheck this setting if the route to the app changes. |
| `SIMULATOR_ENABLED` | Optional | Default `true`. Set `false` to pause automatic simulation. |
| `SIMULATOR_INTERVAL_MS` | Optional, Render Environment | Default `2300`. See the [2,000 ms cadence verification and manual rollout](benchmarks/phase-11c1-cadence.md). |
| `AI_WORKER_ENABLED` | Optional | Default `true`. Controls background commentary and summaries. |
| `AI_MODEL` | Optional | Default `openai/gpt-oss-20b` for Ask, commentary and summaries. |
| `AI_MODERATION_MODEL` | Optional | Defaults to `AI_MODEL` or the built-in model. |
| `AI_REQUEST_TIMEOUT_MS` | Optional | Default `6000`. |
| `AI_REQUESTS_PER_MINUTE` | Optional | Default `10`. Set to the organization’s allowance or lower. |
| `AI_REQUESTS_PER_DAY` | Optional | Default `100`. Set to the organization’s allowance or lower. |
| `AI_COMMENTARY_REQUESTS_PER_DAY` | Optional | Default `40` at the 100-request total. |
| `AI_SUMMARY_REQUESTS_PER_DAY` | Optional | Default `10` at the 100-request total. |
| `AI_ASK_REQUESTS_PER_DAY` | Optional | Default `25` at the 100-request total. |
| `AI_MODERATION_REQUESTS_PER_DAY` | Optional | Default `25` at the 100-request total. |
| `AI_CONCURRENCY` | Optional, Blueprint sets `2` | Default `3` outside the Blueprint. At least one slot stays available for interactive requests. |

`ADMIN_EMAIL`, `ADMIN_PASSWORD` and `ADMIN_NAME` are local inputs to the existing restricted `db:seed` command when an administrator is needed. Test variables belong in local test shells. Keep secrets out of commits, logs, build arguments and all `VITE_` variables. Render terminates public TLS. The browser sends Bearer tokens over the same origin. Express keeps Helmet headers and uses bounded JSON bodies. Production login and signup permit 12 attempts per client IP per minute and at most two concurrent auth operations. Those limits are instance-local. Chat and Ask limits persist in PostgreSQL. [Express proxy configuration](https://expressjs.com/en/guide/behind-proxies/) · [Render ingress and client IP](https://render.com/articles/how-render-handles-ddos-attacks)

The lockfile pins Prisma’s transitive MySQL driver to the patched version identified by its advisory. The application connects to PostgreSQL through `@prisma/adapter-pg`. [MySQL driver dependency advisory](https://github.com/advisories/GHSA-f763-mv98-7rv9)

## Free-tier operation

- **Render:** Free Web Services have 0.1 CPU and 512 MB RAM. They share 750 instance hours per workspace each month and can sleep after 15 minutes without incoming traffic. A cold start can take about a minute. With no payment method, exhausting bandwidth can suspend Free services and exhausting build minutes can block builds for the month. Render can also suspend a Free service for unusually high outbound traffic. [Render Free limits](https://render.com/docs/free) · [Render compute plans](https://render.com/docs/compute-plans)
- **Neon:** The verified Free plan lists 100 compute-unit hours, 1 GB storage, and 5 GB public transfer per project per month, with auto-suspend after five inactive minutes. Continuous simulation keeps the database busy while the service runs. Even a steady 0.25 CU load reaches 100 CU-hours in 400 hours. Monitor the demo project’s usage and let the service sleep when idle. [Neon plan limits](https://neon.com/docs/introduction/plans)
- **Groq:** GPT-OSS 20B currently lists 100 requests/day, 10/minute, 8,000 tokens/minute and 200,000 tokens/day on Free, subject to the organization's actual limits. PostgreSQL records each request before sending it, including calls that fail or time out. Each feature has a rolling 24-hour cap under the shared daily ceiling. Defaults scale down if the total is below 100. Set explicit allocations for larger budgets, or set a feature to zero to disable its upstream requests. Allocations must fit within the total. Background jobs keep the existing minute limit and concurrency reservation for fans. Recent highlights and commentary get priority on three of four claims when their feature has capacity. The fourth uses the oldest available job. Provider cooldowns and token and request reset headers still apply. Other applications using the same Groq organization share its upstream quota. A 2,300 ms ball interval can produce about 37,565 deliveries a day, while the default commentary allocation covers up to 40 requests. Factual delivery text stays available during AI outages. Moderation fails closed when the provider is unavailable. [Groq rate limits](https://console.groq.com/docs/rate-limits)
- **Recovery:** Free-tier sleeping prevents guaranteed 24/7 simulation. PostgreSQL retains sequences, scores, pending picks, chat and AI jobs. The simulator resumes from the committed score and schedules the next delivery without backfilling sleep time. Expired AI leases can be reclaimed. Browsers reconnect with their last applied sequence and replay committed deliveries before reporting **Live**. The WebSocket hub replays in 128-ball database batches and caps queued outbound data at 1 MiB per client. The frontend loads up to 60 deliveries initially and REST pages are capped at 100. Legacy unpaginated history streams in bounded batches but can still consume significant transfer.

## Verify the public URL

1. Open the HTTPS URL and wait for the match centre. Verify both teams, recent deliveries, and a moving score after **Live** appears. A hash route such as `/#scorecard` should survive a browser refresh.
2. Use `curl -fsS https://YOUR-SERVICE.onrender.com/api/health` and expect exactly `{"status":"ok"}`. Check `/api/matches` for `demo` and `/api/matches/demo/balls?limit=5` for stored deliveries. A nonexistent `/api` path should return 404, separate from the SPA.
3. In browser DevTools under **Network → WS**, confirm a same-origin `wss` connection to `/ws`, a `ready` marker and increasing ball sequences. Briefly go offline and return online. Check that missed deliveries replay and the last known score stays visible through reconnect.
4. Create a fan account, sign in, submit an eligible over prediction and check its settlement and standings update. Try one chat message and one Ask request if quota allows. Check that provider outages leave the score and predictions usable. Use a dedicated test account without personal data in the public demo.
5. If you restart the service, note the latest sequence first and verify the new deliveries continue above it. Keep browser screenshots and logs free of tokens and database credentials.

## Troubleshooting and rollback

| Symptom | Check |
| --- | --- |
| First request takes a long time | Check Render’s events and wait for the cold start. Check Neon project usage if startup repeatedly fails. |
| Build failed or frontend missing | Use the repository root and the stated build command. Check that both `apps/api/dist/server.js` and `apps/web/dist/index.html` were built. |
| Boot fails after a release | Confirm the injected runtime URL, the matched direct URL and the locally applied migrations. Re-run migration status in the dedicated database. |
| Health works but scores stop moving | Health reports process liveness. Check Neon reachability, usage limits, simulator settings and committed sequence. |
| WebSocket fails | Use the site's public HTTPS origin and inspect the same-origin `wss` upgrade. Check reconnect and the selected deployment’s logs. |
| Ask or moderation returns 503 | Confirm Groq key, model access and quota. Honor `Retry-After`. Use stored data while the provider recovers. |
| Auth returns 429 | Back off for the stated period. If legitimate clients share the same observed IP unexpectedly, confirm the Render ingress path and `TRUST_PROXY_HOPS` before changing it. |

Keep a known-good Git revision and verify it can run on the current schema. Use **Deploys → Rollback** for an eligible previous deployment or **Manual Deploy → Deploy a specific commit**. Review saved environment settings before the next deploy. A code rollback leaves PostgreSQL data and applied migrations in place. Use a forward migration if the old revision is incompatible. [Render rollback options](https://render.com/docs/rollbacks)

## Local production verification

Use a fresh, migrated local PostgreSQL database. Run `npm run build:production` for a clean lockfile install or `npm run build` with an existing install. Set `NODE_ENV=production`, `DATABASE_URL` and a randomly generated `JWT_SECRET` before running `npm run start:production`. Open the local port directly in the browser.

For automated verification, keep the development tools installed with `npm ci --include=dev` and build with `npm run build`. Point `PRODUCTION_SMOKE_DATABASE_URL` at a **fresh migrated local database** and run `npm run test:production`. It starts and restarts the compiled API, uses Playwright Chromium and a test-only Groq substitute, and spends no live quota. Optionally set `PLAYWRIGHT_EXECUTABLE_PATH` to an installed Chromium-compatible browser. With a separate compiled instance running against a disposable database, run `npm run test:load:ws -- --url ws://127.0.0.1:3000/ws --clients 50 --balls 20 --reconnect 10`. For the public test after deployment, substitute `wss://krikbuzz-live-508a.onrender.com/ws` and allow the service to finish waking up before the timed run. See [the benchmark metrics](../README.md#load-verification).

The Phase 9A run against local PostgreSQL received all 1,000 expected deliveries and all 30 replayed deliveries. The p95 elapsed time from database transaction start to client receipt was 50 ms, and p95 reconnect replay took 58.78 ms. The Windows Node process had a 161.1 MiB resident working set before the benchmark and at the largest one-second sample. These figures describe the local test host.
