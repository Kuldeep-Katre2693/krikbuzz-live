# Earlier verification and benchmark evidence

These prior-phase measurements were recorded on development or disposable environments. The [final public evidence](../FINAL_VERIFICATION.md) is reported separately. URLs and migration IDs in these excerpts refer to the setups used at the time.

### Load verification

See [realtime scaling](../SCALING.md) for the optional two-server Redis setup and failover test.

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

### Provider capacity and cost

The worker uses `AI_MODEL` with `openai/gpt-oss-20b` as the default. The same Groq integration handles strict structured output for commentary, summaries, Ask, and moderation. `AI_WORKER_ENABLED=false` leaves jobs durable without making background requests. `AI_REQUESTS_PER_MINUTE`, `AI_REQUESTS_PER_DAY`, and `AI_CONCURRENCY` default to 10, 100, and 3. PostgreSQL tracks the shared request ceiling and feature allocations of 40 commentary, 10 summaries, 25 Ask, and 25 moderation requests per rolling day by default. Background work also leaves at least one concurrency slot per API process for interactive requests. HTTP 429 backoff and provider quota headers can further restrict all features. [Deployment settings](../DEPLOYMENT.md#environment-variables) · [Provider limits](https://console.groq.com/docs/rate-limits)

The configured key's smoke requests returned a limit of **100 requests/day and 8,000 tokens/minute**, with 81 daily requests and 7,542 minute tokens remaining on the last response. Groq also supplied reset headers. The public Free plan lists 10 requests/minute for this model. The 2300 ms scheduler projects about **37,565 balls/day** and **26.09 balls/minute** before manual deliveries. This phase uses one online inference per ball. At the measured six-delivery averages of 300.17 input tokens and 113 output tokens, commentary alone needs about 10,779 tokens/minute, 11.28 million input and 4.24 million output tokens/day, and 1.127 million requests per 30 days. At published model prices of $0.17 and $0.36 per million input and output tokens, commentary alone estimates **$3.45/day or $103.35 per 30 days**, excluding summaries, moderation, Ask, and retries. The current key cannot sustain per-ball inference continuously. PostgreSQL keeps the backlog, and the fallback remains visible during the wait. [Groq model pricing](https://console.groq.com/docs/models)

The real smoke test used `openai/gpt-oss-20b` for six delivery types, one innings summary, and four Ask requests. It returned the stored top scorer and a 5.57 run rate, and declined the future-result and prompt-injection questions. Commentary requests used 292–307 input and 77–166 output tokens, in 339–797 ms. The summary used 260 input and 129 output tokens in 784 ms. The Ask calls used 311–318 input and 30–67 output tokens in 488–528 ms.

The existing GPT-OSS request already sets `reasoning_effort: 'low'`, the lowest supported setting. Shorter prompts and a smaller completion cap could reduce tokens, but the previous six examples do not establish that either would preserve valid, grounded output across all delivery types. Prompt changes would also leave the daily request bottleneck in place. A synchronous request covering several deliveries could amortize shared instructions and requests, at the cost of waiting for more balls and validating and retrying each result independently. Phase 9D keeps the measured settings and single-delivery job path. [Groq reasoning options](https://console.groq.com/docs/reasoning)

The live commentary included “A dot ball from Iraaj Sawant to Arin Deshmane,” “Arin Deshmane takes four off Iraaj Sawant,” “Six runs for Arin Deshmane off Iraaj Sawant,” “A wicket for Iraaj Sawant as Arin Deshmane is bowled,” “A wide adds 1 run to the total,” and “A no-ball from Iraaj Sawant with 1 run off the bat.” Early diagnostic requests produced whitespace or literal-score variants the initial validator rejected. The final run completed all 11 cases.

For a separate live test, use a fresh migrated disposable schema named `phase7_smoke_…` in `AI_SMOKE_DATABASE_URL` and run `node apps/api/test/live/groq-match-smoke.ts` with the server-side key configured. The script paces its 11 requests and stops when it encounters a failed decision.
