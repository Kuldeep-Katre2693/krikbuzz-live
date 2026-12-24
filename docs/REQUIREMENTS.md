# Challenge requirements

Krikbuzz Live is a real-time cricket match centre for a full-stack developer evaluation. The submission deadline is December 27, 2026 at 11:59 PM IST. The public demo match ID is always `demo`. [Public demo](https://krikbuzz-live-508a.onrender.com/)

## API contract

| Method | Path | Request body | Response or access rule supplied in brief |
| --- | --- | --- | --- |
| GET | `/api/health` | | HTTP 200 with exactly `{"status":"ok"}` |
| POST | `/api/auth/signup` | `{email,password,name}` | `{"token":"...","user":{...}}` |
| POST | `/api/auth/login` | `{email,password}` | `{"token":"...","user":{...}}` |
| GET | `/api/matches` | | |
| GET | `/api/matches/:id/balls?since=<seq>` | | `{"balls":[...]}` |
| POST | `/api/matches/:id/predictions` | `{innings,over,bucket}` | Bucket is one of `0-5`, `6-10`, `11+`. |
| GET | `/api/matches/:id/leaderboard` | | |
| POST | `/api/matches/:id/chat` | `{text}` | |
| POST | `/api/matches/:id/ask` | `{question}` | `{"answer":"..."}` |
| POST | `/api/matches/:id/simulate` | | Admin only. |

Protected HTTP requests use `Authorization: Bearer <token>`. Signup never accepts a role selected by the user. Blank table cells indicate details absent from the supplied brief.

## WebSocket contract

Connect to `/ws?matchId=<id>&since=<seq>`. Every ball message includes `"type": "ball"` and an increasing integer `seq`. Clients reconnect with the last processed `seq`. The server sends missed balls in sequence order before live delivery resumes. PostgreSQL persists the sequence across server restarts and demo cycles.

## Mandatory

### M1 Auth and roles

Sign up and log in; roles fan and admin enforced on the server.

### M2 Live feed

Every delivery stored with a sequence number; scoreboard with runs, wickets, overs (legal balls only) and run rate, correct to the ball.

### M3 Realtime

WebSocket fan-out to every fan of a match within 1 second; a reconnecting client sends its last seq and gets every missed ball, in order, before live ones.

### M4 Predictions

Before each over, fans predict the runs bucket for the next over. Locked when the over starts, one prediction per fan per over, scored after the over (10 for the right bucket, 3 for the next one), live leaderboard.

### M5 Fan chat

Realtime chat per match, a rate limit (5 messages per 10 seconds), and AI moderation that blocks abuse (HTTP 422).

### M6 AI

(a) one line of AI commentary for every ball, generated from the ball data only and never blocking the live feed;
(b) "Ask the match" answers questions like "who is the top scorer?" from stored data, never inventing a number, and refusing what the data can't answer.

### M7 Product quality

Responsive mobile UI, loading, empty and error states, keyboard and screen-reader basics.

## Good to have

### G1

Scale the WebSocket hub across 2 instances with Redis pub/sub.

### G2

An AI innings summary with 3 highlights when an innings ends.

## Phase 2 scope

Add the PostgreSQL user model and migration, signup and login, Bearer authentication, server-side roles, and a controlled admin provisioning command. The health endpoint and UI carry forward from Phase 1.

## Requirement evidence matrix

Public browser, API and physical-device findings are recorded in [final verification](FINAL_VERIFICATION.md). Where a row reports a bounded run, its result applies to the stated sample. The [security audit](SECURITY.md) records residual risks.

| Requirement | Status | Implementation | Automated evidence | Public evidence and limitations |
| --- | --- | --- | --- | --- |
| M1 · Signup, login and enforced roles | Implemented and verified | [Auth service](../apps/api/src/services/auth.ts), [auth middleware](../apps/api/src/middleware/auth.ts), [admin seed](../apps/api/src/seed-admin.ts) | [Auth API](../apps/api/test/auth.test.ts) and [database tests](../apps/api/test/auth.database.test.ts) cover token handling, fan signup and persistence. | Fan signup/login and profile passed. Fan simulation received HTTP 403. Sessions expire after one hour and the browser holds its token in memory. |
| M2 · Persisted balls, sequences and correct scoreboard | Implemented and verified | [Scoring](../apps/api/src/services/scoring.ts), [match service](../apps/api/src/services/matches.ts), [schema](../apps/api/prisma/schema.prisma), [browser feed](../apps/web/src/useBallFeed.ts) | [Scoring tests](../apps/api/test/scoring.test.ts) and [match database tests](../apps/api/test/matches.database.test.ts) cover extras, innings, restart and rollover. | Score, batting side and run rate matched committed deliveries. The 2,000 ms setting passed the corrected public cadence sample. Free-tier sleep and stalls limit continuous operation. |
| M3 · WebSocket fan-out within one second and ordered reconnect | Passed in the measured public sample | [Hub](../apps/api/src/realtime/hub.ts) and [client cursor/recovery](../apps/web/src/useBallFeed.ts) | [WebSocket database tests](../apps/api/test/websocket.database.test.ts) and [load runner](../apps/api/test/load/websocket-load.ts). | 50 clients, 20 balls, 1,000/1,000 deliveries, zero gaps, duplicates or disorder. All 10 reconnects recovered 30/30 missed balls. Maximum publication-to-receipt upper bound was 544.95 ms. [Public result](benchmarks/phase-11c1-public-ws.json) |
| M4 · Next-over picks, lock, duplicate prevention, points and live standings | Implemented and verified | [Prediction service](../apps/api/src/services/predictions.ts), [window and scoring](../apps/api/src/services/prediction-scoring.ts), [constraints](../apps/api/prisma/schema.prisma) | [Scoring tests](../apps/api/test/prediction-scoring.test.ts) and [database tests](../apps/api/test/predictions.database.test.ts). | Pick accepted, duplicate returned 409, the over settled for three points, and live and REST standings agreed. Picks on unplayed overs may be cancelled when an innings ends. |
| M5 · Realtime chat, five attempts per ten seconds and AI moderation | Implemented and verified with provider availability | [Chat service](../apps/api/src/services/chat.ts), [limiter](../apps/api/src/services/chat-rate-limit.ts), [moderator](../apps/api/src/ai/moderation.ts) | [Chat API](../apps/api/test/chat.test.ts), [chat database tests](../apps/api/test/chat.database.test.ts) and [Redis integration](../apps/api/test/redis/multi-instance.ts). | Real public chat returned 201 for cricket discussion and 422 for targeted abuse. Quota or provider errors can make posting temporarily unavailable. |
| M6a · Generated commentary for every ball, outside the delivery path | Async implementation verified. Per-ball coverage remains incomplete on Free. | [AI worker](../apps/api/src/ai/jobs.ts), [grounding](../apps/api/src/ai/grounding.ts) and [database enqueue triggers](../apps/api/prisma/migrations/20261222180000_create_match_ai_jobs/migration.sql). | [Grounding tests](../apps/api/test/match-ai.test.ts), [AI database tests](../apps/api/test/match-ai.database.test.ts), and [AI outage fixture](../apps/api/test/load/ai-outage.ts). | Production recorded 24 real outputs over the 24 hours sampled on December 24. Every delivery retains factual play text. Generated output is separately labelled and depends on the quota. |
| M6b · Ask from stored data and decline unavailable facts | Implemented and verified with provider availability | [Ask route](../apps/api/src/routes/match-ai.ts), [intent validation](../apps/api/src/ai/grounding.ts), [deterministic statistics](../apps/api/src/services/cricket-stats.ts). | [Grounding tests](../apps/api/test/match-ai.test.ts) and [compiled smoke](../apps/web/test/production-smoke.ts). | The real score answer matched committed ball #5585. The ticket-price question received a refusal. Interactive inference pauses during a shared provider cooldown. [Live AI evidence](FINAL_VERIFICATION.md#phase-11c2-ai-availability) |
| M7 · Responsive match centre, loading/error/empty states and basic accessibility | Implemented and exercised | [Application](../apps/web/src/App.tsx), [styles](../apps/web/src/styles.css), [authentication dialog](../apps/web/src/AuthDialog.tsx). | [Browser fixture](../apps/web/test/mocked.spec.ts) and [end-to-end browser test](../apps/web/test/integration.spec.ts). | Public desktop and mobile-sized layouts, offline state and reconnection were exercised. The review covers basic keyboard and screen-reader support. [Screenshots](FINAL_VERIFICATION.md#public-screenshots) |
| G1 · Two-instance Redis Pub/Sub | Verified on isolated Linux CI | [Redis bus](../apps/api/src/realtime/bus.ts), [hub](../apps/api/src/realtime/hub.ts), [Redis workflow](../.github/workflows/redis-integration.yml). | [Two-instance CI](https://github.com/Kuldeep-Katre2693/krikbuzz-live/actions/runs/51629303769) exercised two compiled backends and broker restart. | Public Render runs a single instance. Capacity at 100,000 viewers is untested. [Scaling design](SCALING.md#capacity-beyond-two-backends) |
| G2 · AI innings summary with three highlights | Implemented and verified when inference is available | [AI worker](../apps/api/src/ai/jobs.ts) and [validation](../apps/api/src/ai/grounding.ts). | [AI database tests](../apps/api/test/match-ai.database.test.ts) and [Redis integration](../apps/api/test/redis/multi-instance.ts). | Nine genuine summaries completed in the sampled 24 hours, including cycle 20 innings 2. Timing and coverage depend on Groq capacity. |

## Additional delivered features

| Feature | Status and source | Automated evidence | Public or physical evidence and limits |
| --- | --- | --- | --- |
| Installable PWA and offline match centre | Implemented in the [manifest](../apps/web/public/manifest.webmanifest), [service worker](../apps/web/sw.js) and [local snapshot](../apps/web/src/offlineMatch.ts). | [Offline and update smoke](../apps/web/test/offline-smoke.ts). | Windows installed Chrome passed standalone launch, offline launch and recovery from an injected backend outage. Physical mobile install and offline recovery were reported. The first mobile launch failure remains unexplained. |
| Voice input for Ask | Implemented in the [speech recognition hook](../apps/web/src/useSpeechRecognition.ts) and [Ask panel](../apps/web/src/MatchAiPanel.tsx). | [Controlled browser speech smoke](../apps/web/test/voice-smoke.ts). | The operator reported successful physical speech transcription. Browser support and microphone access vary. [Voice instructions](VOICE.md) |
| Wicket Web Push | Implemented with an [ownership-scoped router](../apps/api/src/push/router.ts), [delivery worker](../apps/api/src/push/worker.ts) and [notification click handler](../apps/web/sw.js). | [Outbox/transport tests](../apps/api/test/wicket-push.test.ts) and [compiled browser push smoke](../apps/web/test/push-smoke.ts). | The operator reported genuine delivery with the app closed and notification tap opening the match. Earlier automated public push enrollment failed. Provider and browser permissions affect support. [Notification instructions](NOTIFICATIONS.md) |
| Zero-budget public deployment | One Render Free service and managed PostgreSQL. [Blueprint](../render.yaml) and [operations guide](DEPLOYMENT.md). | [Linux build workflow](../.github/workflows/linux-production-build.yml) and [compiled production smoke](../apps/web/test/production-smoke.ts). | HTTPS, assets, health, public API and WSS passed. Cost remained ₹0. Cold starts and free-tier caps remain. |
