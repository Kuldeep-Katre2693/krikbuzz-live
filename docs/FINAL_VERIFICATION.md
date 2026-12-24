# Final production acceptance

Testing took place on **24 December 2026 UTC** against the [public Render service](https://krikbuzz-live-508a.onrender.com/). The expected deployed revision was [`f86d6bdfb0a972906752e8b91a90e6fa44190476`](https://github.com/Kuldeep-Katre2693/krikbuzz-live/commit/f86d6bdfb0a972906752e8b91a90e6fa44190476). Public JavaScript, CSS and manifest matched a local build byte for byte. The homepage and service worker logic and asset list matched after normalizing line endings and the generated cache-version stamp. The public API does not provide a backend build SHA, so the exact running backend revision could not be independently read. Both CI workflows passed on the expected revision. [Linux production build](https://github.com/Kuldeep-Katre2693/krikbuzz-live/actions/runs/51567223969) · [Two-backend Redis integration](https://github.com/Kuldeep-Katre2693/krikbuzz-live/actions/runs/51567223972)

## Public endpoints

| Check | Observed result |
| --- | --- |
| HTTPS homepage | HTTP 200 with compiled HTML |
| JavaScript and CSS | HTTP 200 with the expected MIME types and immutable caching |
| `GET /api/health` | HTTP 200 with the exact body `{"status":"ok"}`. The request took 0.60 seconds. No cold start was observed |
| `GET /api/realtime` | HTTP 200 with `{"transport":"local","status":"ready"}` |
| `GET /api/matches` and delivery history | HTTP 200. The `demo` cursor advanced from 1189 to 1191. History returned deliveries 1190 and 1191 in order |
| Scorecard, leaderboard and chat history | HTTP 200 for each. The scorecard snapshot was at sequence 1191 |
| Unknown API route | HTTP 404 |
| Manifest and worker | HTTP 200 with revalidation. The manifest declared standalone display |
| PNG icons | HTTP 200 for 192×192, 512×512 and maskable 512×512 assets |
| Authenticated wicket configuration | HTTP 200 with availability enabled and a public VAPID key present. Anonymous request returned HTTP 401 |

## Initial public 50-client benchmark

The run delivered **1,000 of 1,000** messages across 20 consecutive live balls, with **zero missing, duplicate or out-of-order deliveries**. All **10 reconnects** succeeded. The clients recovered all **30 replayed balls**. The benchmark exited with code 1 because one commit acknowledgement interval exceeded three seconds. [Original benchmark JSON](benchmarks/phase-11c-public-ws.json)

| Metric | Initial acceptance run | Earlier reference run |
| --- | ---: | ---: |
| Median live publication-to-receipt latency | 71.44 ms | 69.08 ms |
| p95 live latency | 87.66 ms | |
| p99 live latency | 162.80 ms | |
| Maximum estimated live latency | 168.01 ms | |
| Maximum live latency upper bound | 217.40 ms | 134.19 ms |
| Maximum commit acknowledgement interval | **3,082.26 ms** | 2,452.48 ms |

Clock synchronization produced 12 valid samples with no invalid samples. The estimated server-minus-client offset was **242.24 ms**, with a **98.81 ms** round trip and **±49.39 ms** uncertainty. All 970 live receipts had timing data. The latency upper bound passed the 1,000 ms check.

The median commit acknowledgement interval was 2,445.88 ms across 19 intervals. Delivery **#1192** had the sole interval above three seconds, by **82.26 ms**. The persisted record identifies it as a legal, non-wicket final ball of over 20. The cause remains undetermined. [Cadence diagnosis](benchmarks/phase-11c1-cadence.md)

## Phase 11C.1 corrective deployment

On **24 December 2026 UTC**, the operator confirmed that the manual Render deployment with `SIMULATOR_INTERVAL_MS=2000` completed and the public health endpoint returned OK. The single post-deploy benchmark exited with code **0** and passed every acceptance threshold. [Corrective benchmark JSON](benchmarks/phase-11c1-public-ws.json)

| Public metric | Initial acceptance run | After the 2,000 ms correction |
| --- | ---: | ---: |
| Concurrent clients and consecutive live balls | 50 × 20 | 50 × 20 |
| Deliveries received | 1,000 / 1,000 | 1,000 / 1,000 |
| Missing / duplicate / out of order | 0 / 0 / 0 | 0 / 0 / 0 |
| Successful reconnects and replays | 10 / 10 and 30 / 30 | 10 / 10 and 30 / 30 |
| Publication-to-receipt latency, median / p95 / p99 | 71.44 / 87.66 / 162.80 ms | 70.83 / 94.74 / 432.99 ms |
| Maximum estimated publication-to-receipt latency | 168.01 ms | 501.04 ms |
| Maximum publication-to-receipt upper bound, limit 1,000 ms | 217.40 ms | **544.95 ms** |
| Maximum fan-out arrival spread | 102.32 ms | 437.16 ms |
| Maximum reconnect replay time | 564.32 ms | 576.29 ms |
| Maximum transaction-start interval | 2,891 ms | 2,154 ms |
| Median commit acknowledgement interval | 2,445.88 ms | 2,122.34 ms |
| Maximum commit acknowledgement interval, limit 3,000 ms | 3,082.26 ms | **2,178.07 ms** |
| Maximum publication interval | 3,082.27 ms | 2,178.07 ms |
| Commit acknowledgement intervals above 3,000 ms | 1 | **0** |

The maximum commit acknowledgement interval fell by **904.19 ms**. The publication-to-receipt upper bound rose by **327.55 ms** and remained below the limit. There were 970 timed live receipts and 30 replayed messages. Clock synchronization used 12 valid samples, with a 90.04 ms round trip and ±43.91 ms uncertainty. Publication-to-receipt latency starts after commit. Fan-out spread measures the difference between first and last live receipts for a delivery.

The cadence pass covers 19 intervals on the public Free service. Scheduler delay was unavailable from the public benchmark. Free-tier cold starts and longer stalls remain possible. See the [follow-up AI checks](#phase-11c2-ai-availability) and [installed-app verification](#phase-11c2-installed-pwa-and-physical-device) for the remaining acceptance work.

## Authentication, match and predictions

- One dedicated **Acceptance Fan** account signed up with HTTP 201 and logged in with HTTP 200. The authenticated profile returned HTTP 200 with the fan role. Its admin simulation request returned HTTP 403.
- The live scoreboard advanced while Chromium was connected. At delivery 1248, its **60/5**, **8.1 overs**, and **7.35 run rate** matched the persisted delivery. The public history samples also matched the over and run-rate calculations.
- The server advertised innings 1, over 10 as eligible. A **6–10** pick returned HTTP 201, and the duplicate returned HTTP 409 with the duplicate-specific response. The persisted over contained six deliveries totaling **3 runs**. Settlement returned the **0–5** bucket and **3 points**, which matched both the realtime leaderboard event and the public standings.
- Reconnecting after the offline test replayed deliveries **1264–1266** in order from saved sequence **1263**. The match returned to **Live** after the ready acknowledgement. The test account and its settled prediction remain in production.

## Actual AI

The read-only production quota check at **11:10:53 UTC** showed **17 rolling-day reservations** and an active persisted Groq cooldown of **15,847 seconds**. The public AI endpoint reported the background worker enabled. Its current snapshot showed no generated commentary or summary. PostgreSQL held **nine historical Groq commentary records** and **zero completed Groq summaries**. Historical delivery **#6** returned HTTP 200 with commentary text and generation time matching the stored Groq job from **23 December 2026 at 15:34:10 UTC**.

The initial acceptance run made no fresh inference requests because of the active cooldown. The follow-up below exercised Ask and moderation after it expired.

## Phase 11C.2 AI availability

On **24 December 2026 at 17:29:58 UTC**, a read-only production query found zero seconds of persisted cooldown remaining. The recorded deadline was **15:35:00 UTC** that day. The application had 50 rolling-day reservations immediately before the live checks and 54 afterward. At the configured/default 100-request daily ceiling that leaves **46 local reservations**. Exact remaining upstream allowance depends on the Groq organization and was unavailable from these public endpoints. The first current background reservation ages out at **15:35:00 UTC on 25 December**.

| Feature | Used in the rolling day after testing | Default daily cap | Local slots left at the default cap |
| --- | ---: | ---: | ---: |
| Ask | 2 | 25 | 23 |
| Chat moderation | 2 | 25 | 23 |
| Commentary | 40 | 40 | 0 |
| Innings summaries | 10 | 10 | 0 |

The four live requests added two reservations to each interactive feature. Reservations are committed before the upstream call and include failures. The worker checks each background feature before claiming jobs. It sleeps when both are blocked. At 10 requests per minute and concurrency 2, the app stops admitting background work at eight shared reservations per minute and keeps one concurrent slot for interactive work. The global cooldown applies to every task and model in this deployment through a single persisted `groq` row. It can follow a 429, exhausted request or token headers, or certain provider authorization errors. The row stores a deadline without the originating model, task, or response headers. The earlier cooldown therefore cannot be attributed to a specific model or to the background worker.

Groq publishes organization-level Free limits by model. Both GPT-OSS 20B and GPT-OSS 120B are listed at 10 RPM, 100 RPD, 8,000 TPM and 200,000 TPD, and both support the strict structured outputs this app requires. Check the organization's Limits page before assuming separate usable model allowance. Existing `AI_MODERATION_MODEL` selects a different model while sharing the app's reservations and cooldown. A model change has no demonstrated benefit for this evaluation. [Groq rate limits](https://console.groq.com/docs/rate-limits) · [Structured outputs](https://console.groq.com/docs/structured-outputs) · [Project quotas](https://console.groq.com/docs/projects) · [Billing](https://console.groq.com/docs/billing-faqs)

One dedicated fan account made exactly four requests that invoked live inference. The accepted chat message and test account remain in production.

| Live check | Result |
| --- | --- |
| Grounded Ask | HTTP 200. Mumbai Blazers 123/3 after 13.4 overs in cycle 24 through #5585. Those figures matched the persisted delivery. |
| Question about ticket prices | HTTP 200. The answer said the stored match data could not supply that information. |
| Acceptable chat | HTTP 201. The single cricket message was persisted. |
| Abusive chat | HTTP 422. The submitted text was absent from chat history. |

The read-only query found 24 real Groq commentary completions and nine innings summaries in the preceding 24 hours. The latest were commentary for ball #5177 at **15:41:02 UTC** and the cycle 20 second-innings summary at **15:36:04 UTC**. Both used GPT-OSS 20B. The active public cycle's snapshot had zero generated commentary entries during the bounded test. No background work was forced and no deterministic commentary was counted as inference.

### Zero-cost evaluation configuration

Keep the existing Groq Free account and GPT-OSS 20B. When the operator wants to reserve more headroom for evaluation, use these Render environment values after checking that the existing organization limit supports 100 requests per day and 10 per minute.

```dotenv
AI_REQUESTS_PER_DAY=100
AI_REQUESTS_PER_MINUTE=10
AI_CONCURRENCY=2
AI_WORKER_ENABLED=true
AI_COMMENTARY_REQUESTS_PER_DAY=10
AI_SUMMARY_REQUESTS_PER_DAY=5
AI_ASK_REQUESTS_PER_DAY=40
AI_MODERATION_REQUESTS_PER_DAY=45
```

This sets aside 85 of the 100 local daily slots for interactive requests, up from 50. Commentary and summaries retain 15 attempts combined. Moderation continues to fail closed and Ask answers from stored statistics after the model classifies the question. Background results remain selective. The shared provider cooldown, token limits and organization usage can still interrupt all features. Existing reservations carry across deploys. Lower background caps will pause already-exhausted features until enough reservations age out. Applying the values requires a manual environment redeploy and no migration. These values were validated against the application schema and budget logic locally. They were not applied to Render.

## PWA, voice and wicket alerts

- Chromium loaded the real HTTPS service worker, showed **Install Krikbuzz**, and cached the HTML, JavaScript, CSS, manifest and icons. The app cache contained no API routes.
- With browser networking disabled, the production page reloaded from its service worker while a direct API fetch failed. The browser restored **73/7 at 10.3 overs**, delivery **1263**, and the exact saved timestamp. Prediction, chat, Ask and voice controls could not submit while offline. Sign-in was disabled after reload. Networking restoration replayed the three missed deliveries before the live status returned.
- Edge exposed both speech recognition interfaces, one audio input, and the microphone control. A browser attempt returned **“No speech was detected.”** It produced no transcript and sent **zero Ask requests**.
- The live authenticated API reported VAPID enabled, and the alerts control showed granted notification permission. A bounded native PushManager probe on the public origin returned **`AbortError` — “Registration failed - permission denied”** during browser enrollment. The production database showed **zero remaining test subscriptions** from that probe. No simulated notification was counted.

## Phase 11C.2 installed PWA and physical device

**Operator-reported on a physical mobile device.** The public website worked and the app installed to the home screen. The installed app initially did not open. Offline reload and subsequent live recovery worked. Native speech transcribed a spoken question. Genuine wicket notifications arrived with the application window closed, and tapping a notification opened the match. Ask and chat were unavailable at that time. The four later AI checks above came from separate automated requests.

**Automated on Windows Chrome against public HTTPS.** In a fresh profile, Chrome installed the PWA and opened the manifest's start URL in standalone mode through the DevTools Protocol. After closing the app window, reopening it with networking disabled displayed the service worker's cached shell and saved score. Restoring connectivity returned the app to Live. A separate installed launch with browser-injected API HTTP 502 responses and a rejected WebSocket showed the saved score and the retry notice. Removing the injected failure returned the app to Live.

The public manifest uses `id=/`, `start_url=/`, `scope=/`, and standalone display. The service worker controls the same origin root, serves the precached HTML for app navigations and leaves API, authenticated requests and WebSockets to the network. A build derives the cache version from the shell and assets. The old cache remains usable while a new worker waits for open clients to close. Failed initial shell downloads cannot provide an offline launch until a later successful visit. The Windows test did not reproduce the reported first mobile launch failure or establish a link to the earlier 502. No production code or service worker change was needed.

If the mobile failure recurs, keep the installed app and capture the device model, OS/browser versions, exact time and timezone, network type, a screenshot of the first error, and whether it happened immediately after install or after an update. On the same device, open the public homepage and `/api/health` in the installing browser. Record whether both fail, or whether only the home-screen app fails. After the browser shows Live, close all Krikbuzz tabs and its app window and relaunch from the icon online. Then retry in airplane mode and restore connectivity. If it still fails, capture the launch URL, document request status, service worker state, and first console error through Android Chrome remote debugging or Safari Web Inspector before reinstalling.

The local production smoke suite passed compiled offline reload, cache replacement and privacy, and ordered live replay. It used fixtures for AI, speech recognition and push transport. All 51 targeted AI and chat regression tests passed on isolated PostgreSQL. This documentation-only follow-up did not trigger a new Linux build.

## Public screenshots

- [Live scoreboard](screenshots/final/live-desktop.png)
- [Prediction eligibility](screenshots/final/prediction-mobile.png)
- [Realtime standings after settlement](screenshots/final/leaderboard-desktop.png)
- [Offline match centre and saved timestamp](screenshots/final/offline-mobile.png)
- [Live after reconnect](screenshots/final/recovered-mobile.png)
- [Voice input control](screenshots/final/voice-control.png)
- [Wicket alert controls](screenshots/final/wicket-alerts.png)

## Phase 11D submission verification

The final sequential regression run used a clean tracked-source checkout, a lockfile installation, and two isolated local PostgreSQL databases. All eight migrations applied to both isolated databases. The compiled smoke suite used provider and browser fixtures where applicable. The public results above come from separate live checks.

| Check | Result |
| --- | --- |
| `npm ci --include=dev` | Clean Windows installation passed. Node.js 22.23.1, npm 10.9.8. |
| `npm run typecheck` | Passed. |
| `npm run test` | 194 tests passed across 15 backend test files. |
| `npm run test:web` | All seven Playwright browser tests passed. |
| `npm run test:e2e` | Browser integration against Express and PostgreSQL passed. |
| `npm run build` | Shared package, API and production web bundle built successfully. |
| `npm run test:production` | Compiled production smoke passed, including offline/cache update, ordered replay, voice and push fixtures, and simulated provider failure. |
| `npm run lint`, `npm run prisma:validate` | Both passed. |
| `npm audit` | Zero known vulnerabilities reported. |
| `git diff --check` | Passed. |

The [security review](SECURITY.md) found no critical or high findings. The [requirements matrix](REQUIREMENTS.md#requirement-evidence-matrix) records partial per-ball AI coverage and the [scaling analysis](SCALING.md#capacity-beyond-two-backends) separates verified capabilities from the 100,000-viewer design. The submission update is documentation-only. The existing public deployment needs no new rollout for this phase. Benchmark evidence remains intact.

The initial acceptance checks added one fan and one prediction through normal public endpoints. The operator made the cadence correction through a manual deployment on the existing Free service. The AI and installed-app follow-up required no deployment or migration. Deployment expenditure remained **₹0**.
