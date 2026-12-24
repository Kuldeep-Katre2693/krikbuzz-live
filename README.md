# Krikbuzz Live

Krikbuzz Live is a responsive cricket match centre for an always-running simulated T20 match. The React app shows live scores and scorecards and lets fans predict over totals, chat and ask questions about the match. The Express API serves persisted match data from PostgreSQL and streams deliveries over a single WebSocket per viewer.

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

Set `JWT_SECRET` to a securely generated random secret of at least 32 bytes. The server checks it at startup. `PORT` defaults to 3000. Add a server-side `GROQ_API_KEY` to enable chat submission.

## Database setup

Run this from the repository root after configuring the development branch:

```powershell
npm.cmd run db:migrate
```

The migrations add users, cricket match data, predictions, chat messages, and chat rate-limit reservations. API startup creates the `demo` match with two fictional eleven-player rosters, Nagpur Strikers and Mumbai Blazers. Use `npm.cmd run db:seed` after setting `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_NAME` in the server environment. The command creates or updates that email as an admin, including its password. Use a separate account for administrative work.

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

## Fan chat

| Endpoint | Access and success response |
| --- | --- |
| `POST /api/matches/demo/chat` | Fan Bearer token, HTTP 201 with `{message}` |
| `GET /api/matches/demo/chat?limit=50&before=<message-id>` | Public, HTTP 200 with `{messages,nextBefore}`. The limit defaults to 50 and accepts 1–100. Omit `before` to load the newest page. |

```http
POST /api/matches/demo/chat
Authorization: Bearer <fan-token>
Content-Type: application/json

{"text":"Great batting this over!"}
```

```json
{"message":{"id":"chat-id","matchId":"demo","user":{"id":"fan-id","name":"Asha"},"text":"Great batting this over!","createdAt":"2026-12-22T10:00:00.000Z"}}
```

The API trims chat input and accepts up to 500 characters. Public history contains approved messages in chronological order, with message ID as the tie-breaker. Use `nextBefore` for older pages. The browser merges recent history and WebSocket messages by ID on connection and reconnect. Chat history belongs to the public match and survives a demo rollover.

A fan gets five valid submission attempts in any rolling ten seconds across all matches. Abusive submissions and provider failures consume a reservation. HTTP 429 includes a `Retry-After` header in seconds. HTTP 422 means the message was blocked. A missing key, timeout, provider failure, or invalid decision returns HTTP 503. The API sends only the chat text and fixed moderation instructions to Groq.

| Server variable | Behavior |
| --- | --- |
| `GROQ_API_KEY` | Required for chat submission |
| `AI_MODERATION_MODEL` | Optional override for chat moderation |
| `AI_MODEL` | Optional shared model default. Falls back to `openai/gpt-oss-20b`. |
| `AI_REQUEST_TIMEOUT_MS` | Defaults to 6000 ms. Accepts 100–30000 ms. |

The configured model must support Groq strict structured outputs. Quotas are scoped to the Groq organization. The published Free-plan baseline for `openai/gpt-oss-20b` is 10 requests per minute, 100 requests per day, and 8,000 tokens per minute. Check the account's Limits page for its exact quota. Provider throttling maps to chat HTTP 503. The app does not retry moderation requests automatically. [Structured outputs](https://console.groq.com/docs/structured-outputs) · [Groq rate limits](https://console.groq.com/docs/rate-limits)

Run the five-case real-provider smoke test separately with a configured key:

```powershell
node apps/api/test/live/groq-moderation-smoke.ts
```

On Groq `openai/gpt-oss-20b`, cheering and cricket criticism were approved in 1068 ms and 645 ms. Personal abuse, a moderation-bypass instruction, and a threat were blocked in 450 ms, 568 ms, and 501 ms. These were actual upstream requests. Automated tests and the load benchmark inject fake moderation.

## Match AI

See [voice input for Ask the Match](docs/VOICE.md) for browser compatibility, privacy and verification.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/matches/demo/ai` | Public snapshot of the latest 20 commentary states and 10 completed innings with their summary states. Use `?cycle=<number>` to retrieve summaries from an older cycle. |
| `GET /api/matches/demo/balls?since=<seq>` | Historical balls include optional `commentary` when it has been generated and persisted. |
| `POST /api/matches/demo/ask` | Requires a fan Bearer token and JSON `{"question":"Who is the top scorer?"}`. A successful response contains exactly `{"answer":"..."}`. |

Ask is limited to three valid attempts per fan in a rolling minute, with a separate reservation budget from chat. HTTP 429 includes `Retry-After`. An unavailable provider or an invalid intent returns 503. An unsupported question returns an honest refusal in the usual 200 response.

```json
{"answer":"Top scorer: Arin Deshmane with 10 runs. Cycle 1, through ball #16."}
```

Supported questions cover current score, wickets, legal overs, run rate, chase target, runs or balls remaining, required run rate, top scorer, leading wicket-taker, a named batter, recent boundaries or wickets, and a completed cycle's result. Ask uses Groq to classify the question. PostgreSQL and TypeScript calculate the answer from a consistent committed snapshot. Wides do not count as balls faced. No-balls count as faced and do not advance the over. Only the engine's supported bowled dismissals count toward a bowler. [Cricket NSW scorers' manual](https://nswcusa.cricketnsw.com.au/app/uploads/2020/05/Scorers-Manual-030821-w-sheets.pdf#page=47)

The browser shows a deterministic description immediately from the delivery. Separate pending, unavailable, and AI-commentary labels distinguish the later result. Groq writes the wording within a constrained grammar. The server checks outcome and delivery identity against stored records and substitutes or verifies the allowed factual values. Summaries use exactly three model-written highlights grounded in the total, highest scorer, and leading wicket-taker.

```json
{"type":"commentary","matchId":"demo","ballSeq":1,"text":"A dot ball from Iraaj Sawant to Arin Deshmane.","generatedAt":"2026-12-22T10:50:32.920Z"}
{"type":"innings-summary","matchId":"demo","cycleId":"cycle-id","cycleNumber":1,"innings":1,"highlights":["Innings total: Nagpur Strikers 13/10 in 2.2 overs.","With the bat: Arin Deshmane with 10 runs.","With the ball: Ved Kulave with 6 wickets."],"generatedAt":"2026-12-22T10:51:12.098Z"}
```

Neither event advances the ball cursor. Reconnection replays ordered balls and fetches the bounded AI snapshot. PostgreSQL retains completed AI output through restart and cycle rollover.

### Provider capacity and cost

The worker uses `AI_MODEL` with `openai/gpt-oss-20b` as the default. The same Groq integration handles strict structured output for commentary, summaries, Ask, and moderation. `AI_WORKER_ENABLED=false` leaves jobs durable without making background requests. `AI_REQUESTS_PER_MINUTE`, `AI_REQUESTS_PER_DAY`, and `AI_CONCURRENCY` default to 10, 100, and 3. PostgreSQL tracks the shared request ceiling and feature allocations of 40 commentary, 10 summaries, 25 Ask, and 25 moderation requests per rolling day by default. Background work also leaves at least one concurrency slot per API process for interactive requests. HTTP 429 backoff and provider quota headers can further restrict all features. [Deployment settings](docs/DEPLOYMENT.md#environment-variables) · [Provider limits](https://console.groq.com/docs/rate-limits)

The configured key's smoke requests returned a limit of **100 requests/day and 8,000 tokens/minute**, with 81 daily requests and 7,542 minute tokens remaining on the last response. Groq also supplied reset headers. The public Free plan lists 10 requests/minute for this model. The 2300 ms scheduler projects about **37,565 balls/day** and **26.09 balls/minute** before manual deliveries. This phase uses one online inference per ball. At the measured six-delivery averages of 300.17 input tokens and 113 output tokens, commentary alone needs about 10,779 tokens/minute, 11.28 million input and 4.24 million output tokens/day, and 1.127 million requests per 30 days. At published model prices of $0.17 and $0.36 per million input and output tokens, commentary alone estimates **$3.45/day or $103.35 per 30 days**, excluding summaries, moderation, Ask, and retries. The current key cannot sustain per-ball inference continuously. PostgreSQL keeps the backlog, and the fallback remains visible during the wait. [Groq model pricing](https://console.groq.com/docs/models)

The real smoke test used `openai/gpt-oss-20b` for six delivery types, one innings summary, and four Ask requests. It returned the stored top scorer and a 5.57 run rate, and declined the future-result and prompt-injection questions. Commentary requests used 292–307 input and 77–166 output tokens, in 339–797 ms. The summary used 260 input and 129 output tokens in 784 ms. The Ask calls used 311–318 input and 30–67 output tokens in 488–528 ms.

The existing GPT-OSS request already sets `reasoning_effort: 'low'`, the lowest supported setting. Shorter prompts and a smaller completion cap could reduce tokens, but the previous six examples do not establish that either would preserve valid, grounded output across all delivery types. Prompt changes would also leave the daily request bottleneck in place. A synchronous request covering several deliveries could amortize shared instructions and requests, at the cost of waiting for more balls and validating and retrying each result independently. Phase 9D keeps the measured settings and single-delivery job path. [Groq reasoning options](https://console.groq.com/docs/reasoning)

The live commentary included “A dot ball from Iraaj Sawant to Arin Deshmane,” “Arin Deshmane takes four off Iraaj Sawant,” “Six runs for Arin Deshmane off Iraaj Sawant,” “A wicket for Iraaj Sawant as Arin Deshmane is bowled,” “A wide adds 1 run to the total,” and “A no-ball from Iraaj Sawant with 1 run off the bat.” Early diagnostic requests produced whitespace or literal-score variants the initial validator rejected. The final run completed all 11 cases.

For a separate live test, use a fresh migrated disposable schema named `phase7_smoke_…` in `AI_SMOKE_DATABASE_URL` and run `node apps/api/test/live/groq-match-smoke.ts` with the server-side key configured. The script paces its 11 requests and stops when it encounters a failed decision.

## Live WebSocket feed

Connect to `ws://localhost:3000/ws?matchId=demo&since=0`. The endpoint is public and sends each ball as an individual JSON message with top-level `type: "ball"` and `seq`. Live publication can include optional `deliveryTiming` with the publishing process's clock ID and its commit acknowledgement and publication timestamps. Omitted `since` defaults to 0. An invalid subscription is rejected with HTTP 400, an unknown path or match with 404, and a cursor beyond the latest committed sequence with 409.

Reconnect with the last ball the client processed. The hub catches up from PostgreSQL before sending live balls. It pings clients every 30 seconds and terminates a client whose pending output would exceed 1 MiB. The browser hook reconnects with jittered backoff and requests replay if it detects a gap. Vite proxies `/ws` to the same API that serves `/api`.

The subscription also delivers `prediction-window` and `leaderboard` events with the corresponding REST snapshot fields plus `type`. Their `asOfBallSeq` identifies the snapshot revision. The replay cursor advances only on `ball` events. Fetch the window and leaderboard from REST upon reconnect to recover missed updates.

Approved chat is published after the database commit as:

```json
{"type":"chat","matchId":"demo","message":{"id":"chat-id","user":{"id":"fan-id","name":"Asha"},"text":"Great batting this over!","createdAt":"2026-12-22T10:00:00.000Z"}}
```

Chat events do not carry a ball sequence. Publication is scoped to the API process. Recent REST history recovers committed chat during disconnects or failed publication.

With the API running, try the endpoint using Node's native WebSocket client. Replace `since=0` with a sequence previously received to verify reconnect replay.

```powershell
node -e 'const s=new WebSocket(''ws://localhost:3000/ws?matchId=demo&since=0'');s.onmessage=e=>console.log(e.data)'
```

### Load verification

See [realtime scaling](docs/SCALING.md) for the optional two-server Redis setup and failover test.

The default run connects 50 clients to an automatically running API, observes 20 consecutive balls, and reconnects 10 clients. The script exits nonzero if delivery or replay checks fail, or if it cannot establish the latency and committed cadence requirements. No admin credentials are required.

```powershell
npm.cmd run test:load:ws -- --url ws://127.0.0.1:3000/ws --match demo --clients 50 --balls 20 --reconnect 10 --connect-timeout 8000 --latency-threshold 1000
```

External mode samples `/api/clock` before, during and after the run. It intersects offset bounds from the lowest round-trip sample in each round and requires a consistent process clock ID. The report gives the server-minus-client offset, round-trip time and uncertainty, plus estimated live publication-to-receipt latency and its bounds. Missing timing and invalid samples are counted. A pass requires every live latency upper bound to satisfy the threshold. Fan-out spread and replay completion duration are measured separately on the client clock.

The cadence report compares consecutive transaction-start times from PostgreSQL and consecutive commit acknowledgements and publication times from the API process. The commit acknowledgement is recorded after the Prisma transaction promise resolves and includes the return trip from PostgreSQL. The three-second verdict uses those acknowledged commits, and incomplete coverage is inconclusive. For a same-process test, point `WS_LOAD_DATABASE_URL` at a migrated, disposable PostgreSQL database and run `npm.cmd run test:load:ws -- --embedded`. It starts a local API, simulator and WebSocket hub on an ephemeral port and measures with a shared monotonic clock.

Use a fresh migrated disposable schema with `npm.cmd run test:load:ws -- --embedded --prediction-fans 15` to run the same 50-client check with concurrent authenticated prediction submissions and duplicate retries. This workload uses one run per legal delivery so the second over has a verifiable six-run result. It checks the leaderboard against the expected ranks and reports cadence, live latency, and time spent in the settlement queries.

Add `--chat-fans 3` to run concurrent chat and prediction work on the same fresh schema. Each chat fan sends six requests. An injected provider delays each allowed moderation request by 2500 ms. The benchmark checks rate limiting, committed history, realtime delivery, and cadence while moderation is pending.

For Phase 7, use a fresh migrated disposable database for `npm.cmd run test:load:ws -- --embedded --prediction-fans 15 --chat-fans 3 --ai-workload`. That adds a running commentary worker with 1200 ms fake inference and three fans asking questions. No Groq quota is used. A separate outage run uses `node apps/api/test/load/ai-outage.ts` with `WS_LOAD_DATABASE_URL` pointing at a fresh migrated `phase7_outage_…` schema.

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

### Phase 6 load results

| 50-client run | Live ball latency median / p95 / max (ms) | Simulator interval median / max (ms) |
| --- | ---: | ---: |
| Local PostgreSQL, feed only | 5.21 / 16.76 / 19.85 | 2307.36 / 2326.82 |
| Isolated Neon, 3 chatting fans and 15 predicting fans | 4.42 / 10.97 / 15.89 | 2314.57 / 3142.19 |

Both runs delivered all 1,000 ball messages with zero missing, duplicate, or out-of-order deliveries. All 10 reconnecting clients recovered all 30 missed balls. The final mixed run accepted 15 chat messages and rate-limited three attempts, one per fan. The 15 accepted attempts made exactly 15 fake moderation calls. All 50 viewers received all 15 chat messages once and the expected leaderboard. The run accepted 15 predictions, rejected 15 duplicates, and settled in 117.28 ms.

One ball committed while the fake moderation calls were pending. The longest interval overlapping moderation was 2596.15 ms. The final run had one 3142.19 ms interval outside moderation, and the earlier mixed run stayed below three seconds with a 2611.88 ms maximum. The benchmark records simulator cadence for each run, since remote database and scheduling variability can affect individual intervals.

### Phase 7 verification

Local PostgreSQL and isolated Neon each passed 167 tests with zero skips. Typecheck, build, lint, Prisma validation, and `git diff --check` passed. A Chrome test with fake inference observed pending commentary become live without duplicating its delivery, a grounded Ask response, and three realtime innings highlights.

Prisma Migrate applied `20261222180000_create_match_ai_jobs` to the configured Neon development schema. All five migrations were applied with no schema diff. That schema had no existing balls or finished innings. An isolated Phase 6 upgrade fixture backfilled both job types while retaining its historical ball sequence.

The separate fake provider outage lasted 11.75 seconds. Six balls committed while inference failed, and the worker recovered all six pending jobs within 5.52 seconds of provider recovery. Eight balls committed overall, the queue drained, and the maximum interval was 2358 ms.

The final 50-viewer mixed workload on isolated Neon delivered all 1,000 ball messages without gaps, duplicates, or reordering. All ten reconnecting viewers recovered the 30 missed balls. Live latency was 6.46 ms median, 19.38 ms p95, and 24.92 ms maximum. Simulator intervals were 2302.54 ms median and 2690.33 ms maximum, with zero intervals above three seconds. The worker completed 20 jobs at 25.87/minute. It started and finished with one pending job. Commentary latency from committed-ball publication was 1747.55 ms median, 2575.94 ms p95, and 3411.58 ms maximum with a 1200 ms fake inference delay.

The final 50-viewer local feed-only run also delivered all 1,000 balls and replayed all 30 missed balls. Live latency was 6.09 ms median, 24.07 ms p95, and 31.67 ms maximum. Simulator intervals were 2307.88 ms median and 2450.39 ms maximum.

The mixed run accepted 15 predictions, rejected 15 duplicates, and published correct standings to all 50 viewers. It accepted 15 chats, limited three attempts, and sent all approved chat once to all viewers. Ask answered nine requests, limited three, and measured 3355.15 ms median and 3621.77 ms p95 end-to-end under the concurrent synthetic burst.

An earlier mixed run measured a 3217.47 ms delivery interval. Combining the automatic slot check and sequence allocation removed a database round trip. The next run still had a 3170.25 ms interval with 930.64 ms spent before the transaction callback. Reserving one connection for automatic simulation brought the measured maximum to 2690.33 ms at the same 2300 ms setting. This isolates local pool contention and does not guarantee a fixed interval across remote database outages.

## Match centre

See [wicket alerts](docs/NOTIFICATIONS.md) for enabling Web Push and testing delivery with the match page closed.

See [install and offline use](docs/PWA.md) for the production PWA and offline verification.

Open the Vite app to watch the simulated T20 match. **Match** shows the scoreboard, recent balls and the ball-by-ball feed. **Scorecard** shows batting and bowling for both innings of the current cycle. **Predict**, **Standings**, **Chat** and **Match AI** open the fan features. Viewers can follow the match and read chat, standings and highlights publicly. A fan account is required to submit a pick, send a message or ask a question.

The React and TypeScript app uses feature components under `apps/web/src`, shared runtime contracts in `packages/shared`, and one native WebSocket for the whole page. The scoreboard sits above the section navigation. Mobile keeps the team scores and match transitions visible in a compact header on secondary screens. Desktop adds predictions and fan links alongside the match feed. Keyboard users can use the skip link, native radio controls, and the sign-in dialog with Escape and focus return. Delivery labels include text for wickets and extras, and the screen reader announces connection states without announcing each ball.

The browser first loads a match snapshot and up to 60 deliveries ending at that snapshot’s sequence. It then subscribes from that sequence and applies each missing ball in order. During an interruption it keeps the last score visible and reconnects with capped exponential backoff. The feed becomes **Live** after the server finishes replay. Reconnect also refreshes prediction windows, personal picks, standings, AI history and chat history while preserving newer realtime updates. Ball and chat history can be paged, and the browser keeps a bounded number of entries. Account sessions are held in memory and end on refresh or sign-out.

AI may be pending or unavailable as the configured Groq quota is exhausted. The ball feed always shows factual delivery text. Generated commentary and three-highlight summaries are explicitly labelled. Ask returns answers from stored match facts or an unavailable message. Chat requires successful moderation before a message appears.

### Screenshots

- [Mobile match centre](docs/screenshots/mobile-match.png) and [desktop match centre](docs/screenshots/desktop-match.png)
- [Mobile predictions](docs/screenshots/mobile-predictions.png) and [leaderboard](docs/screenshots/leaderboard.png)
- [Fan chat](docs/screenshots/fan-chat.png), [Ask the Match](docs/screenshots/ask-the-match.png) and [sign-in](docs/screenshots/authentication.png)

The screenshots use the disposable browser fixture with fictional names, deliveries and deterministic AI responses.

### Frontend API additions

| Request | Behavior |
| --- | --- |
| `GET /api/matches/demo/scorecard` | Returns `{cycleId, asOfBallSeq, innings}` for the current cycle, with batting and bowling rows derived from persisted deliveries. It includes completed innings of that cycle. The UI refreshes after each completed over, on innings changes, on reconnect and on demand. |
| `GET /api/matches/demo/balls?limit=60&before=101` | Returns at most 60 of the most recent deliveries below sequence 101, in ascending sequence order. `limit` accepts 1–100, `before` is optional and exclusive, and `since` can still restrict the lower bound. The response remains `{balls:[...]}`. The original `since` request without pagination still returns every later delivery. |
| `GET /api/matches` | Adds `firstInningsScore` during a chase, including after the result, so both scores are available on first load. |
| `WS /ws?matchId=demo&since=<seq>&ready=1` | Opts in to a `{type:"ready",matchId:"demo",seq}` message after replay catches up. Viewers using the original subscription parameters keep their existing replay behavior. Availability events report AI retry or failure states as `commentary-unavailable` and `innings-summary-unavailable`. |

## Development

For the single-service Render Free configuration, environment settings and manual Neon migrations, see the [deployment guide](docs/DEPLOYMENT.md).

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

To include the live PostgreSQL tests, set `TEST_DATABASE_URL` to a migrated test database and run `npm.cmd run test`. If you use a pooled URL for test requests, set `TEST_DATABASE_URL_UNPOOLED` to the direct URL for the same database. The database role needs permission to create schemas. The auth suite cleans up its fixture accounts. The match, WebSocket, prediction, and chat suites apply migrations in fresh test schemas and remove them after the run. Unit and in-memory API tests run without a database URL.

Run the frontend tests with Playwright. Install its Chromium browser once or set `PLAYWRIGHT_EXECUTABLE_PATH` to a local Chromium-compatible browser. The mocked suite uses deterministic REST and WebSocket fixtures. The integration suite starts an Express API, applies migrations in a fresh schema in the supplied disposable PostgreSQL database, and writes the screenshots under `docs/screenshots`. It uses deterministic provider responses and consumes no Groq quota.

```powershell
npx.cmd playwright install chromium
npm.cmd run test:web
$env:WEB_E2E_DATABASE_URL = '<disposable PostgreSQL connection URL>'
npm.cmd run test:e2e
```

Phase 5 stabilization passed 120 tests on isolated Neon with zero skips. Typecheck, build, lint, Prisma validation, and `git diff --check` passed. The Phase 5 migration was applied to the configured Neon development database with Prisma Migrate. The development migration history shows all three migrations applied and the schema diff is empty.

Phase 6 passed 149 tests on local PostgreSQL and 149 on isolated Neon, with zero skips. Typecheck, build, lint, Prisma validation, and `git diff --check` passed. Prisma Migrate applied `20261222160000_create_fan_chat` to the configured Neon development database and reports all four migrations applied with no schema drift there or in the test databases. A headless Chrome smoke test with fake moderation confirmed approved submission, escaped text, a live message from another fan, deduplication, and the blocked-message error.

The build produces compiled JavaScript for the API and shared package and static files in `apps/web/dist`. Run `npm.cmd run start -w @krikbuzz/api` to start the compiled API. Serve the web assets with a host that routes `/api` to Express.

## Repository structure

- `apps/api/` holds Express, the simulator, automated tests, and Prisma configuration.
- `apps/web/` holds the Vite development page and typed prediction and feed integrations.
- `packages/shared/` holds the shared API contracts.
- `docs/` holds the [challenge requirements](docs/REQUIREMENTS.md), [architecture](docs/ARCHITECTURE.md), and [implementation plan](docs/IMPLEMENTATION_PLAN.md).
- `AGENTS.md` records permanent project rules.

## Status and roadmap

Phase 9A prepares the compiled app and a Free Render Blueprint. The [deployment guide](docs/DEPLOYMENT.md) covers the local checks and the manual public rollout.
