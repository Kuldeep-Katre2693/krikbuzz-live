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

## Single public 50-client benchmark

The run delivered **1,000 of 1,000** messages across 20 consecutive live balls, with **zero missing, duplicate or out-of-order deliveries**. All **10 reconnects** succeeded. The clients recovered all **30 replayed balls**. The benchmark exited with code 1 because one commit acknowledgement interval exceeded three seconds. No repeat load run was performed. [Raw benchmark JSON](benchmarks/phase-11c-public-ws.json)

| Metric | Final public run | Previous public run |
| --- | ---: | ---: |
| Median live publication-to-receipt latency | 71.44 ms | 69.08 ms |
| p95 live latency | 87.66 ms | |
| p99 live latency | 162.80 ms | |
| Maximum estimated live latency | 168.01 ms | |
| Maximum live latency upper bound | 217.40 ms | 134.19 ms |
| Maximum commit acknowledgement interval | **3,082.26 ms** | 2,452.48 ms |

Clock synchronization produced 12 valid samples with no invalid samples. The estimated server-minus-client offset was **242.24 ms**, with a **98.81 ms** round trip and **±49.39 ms** uncertainty. All 970 live receipts had timing data. The latency upper bound passed the 1,000 ms check.

The median commit acknowledgement interval was 2,445.88 ms across 19 intervals. Delivery **#1192** had the sole interval above three seconds, by **82.26 ms**. The persisted record identifies it as a legal, non-wicket final ball of over 20. This observation does not establish the cause. The commit-cadence criterion remains a release blocker.

## Authentication, match and predictions

- One dedicated **Acceptance Fan** account signed up with HTTP 201 and logged in with HTTP 200. The authenticated profile returned HTTP 200 with the fan role. Its admin simulation request returned HTTP 403.
- The live scoreboard advanced while Chromium was connected. At delivery 1248, its **60/5**, **8.1 overs**, and **7.35 run rate** matched the persisted delivery. The public history samples also matched the over and run-rate calculations.
- The server advertised innings 1, over 10 as eligible. A **6–10** pick returned HTTP 201, and the duplicate returned HTTP 409 with the duplicate-specific response. The persisted over contained six deliveries totaling **3 runs**. Settlement returned the **0–5** bucket and **3 points**, which matched both the realtime leaderboard event and the public standings.
- Reconnecting after the offline test replayed deliveries **1264–1266** in order from saved sequence **1263**. The match returned to **Live** after the ready acknowledgement. The test account and its settled prediction remain in production.

## Actual AI

The read-only production quota check at **11:10:53 UTC** showed **17 rolling-day reservations** and an active persisted Groq cooldown of **15,847 seconds**. The public AI endpoint reported the background worker enabled. Its current snapshot showed no generated commentary or summary. PostgreSQL held **nine historical Groq commentary records** and **zero completed Groq summaries**. Historical delivery **#6** returned HTTP 200 with commentary text and generation time matching the stored Groq job from **23 December 2026 at 15:34:10 UTC**.

No fresh inference request was made. The grounded Ask answer, refusal to invent unavailable facts, accepted chat, HTTP 422 abuse moderation and a fresh AI summary remain unverified under available quota. No factual fallback or mock is counted as a live AI result.

## PWA, voice and wicket alerts

- Chromium loaded the real HTTPS service worker, showed **Install Krikbuzz**, and cached the HTML, JavaScript, CSS, manifest and icons. The app cache contained no API routes.
- With browser networking disabled, the production page reloaded from its service worker while a direct API fetch failed. The browser restored **73/7 at 10.3 overs**, delivery **1263**, and the exact saved timestamp. Prediction, chat, Ask and voice controls could not submit while offline. Sign-in was disabled after reload. Networking restoration replayed the three missed deliveries before the live status returned.
- Edge exposed both speech recognition interfaces, one audio input, and the microphone control. A genuine browser attempt returned **“No speech was detected.”** It produced no transcript and sent **zero Ask requests**. Successful physical microphone-to-text verification remains pending.
- The live authenticated API reported VAPID enabled, and the alerts control showed granted notification permission. A bounded native PushManager probe on the public origin returned **`AbortError` — “Registration failed - permission denied”** during browser enrollment. Genuine provider delivery with the tab closed and clicking or focusing the match therefore remain unverified. The production database showed **zero remaining test subscriptions**. No simulated notification was counted.

## Public screenshots

- [Live scoreboard](screenshots/final/live-desktop.png)
- [Prediction eligibility](screenshots/final/prediction-mobile.png)
- [Realtime standings after settlement](screenshots/final/leaderboard-desktop.png)
- [Offline match centre and saved timestamp](screenshots/final/offline-mobile.png)
- [Live after reconnect](screenshots/final/recovered-mobile.png)
- [Voice input control](screenshots/final/voice-control.png)
- [Wicket alert controls](screenshots/final/wicket-alerts.png)

The checks added one fan and one prediction through normal public endpoints. No production match state was manipulated. No code, hosting configuration or billing plan changed. No deploy was triggered, and deployment expenditure remained **₹0**.
