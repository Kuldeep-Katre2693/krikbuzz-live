# Phase 11C.1 simulator cadence

## Original public result

The [Phase 11C public benchmark](phase-11c-public-ws.json) recorded 1,000 of 1,000 deliveries, 10 of 10 reconnects and a maximum publication-to-receipt upper bound of 217.40 ms. The 3,082.26 ms commit acknowledgement interval at sequence 1192 exceeded the 3,000 ms cadence limit by 82.26 ms. The previous public maximum was 2,452.48 ms.

A read-only query on `krikbuzz_production` confirmed that 1192 was the 120th legal ball of the second innings in cycle 5, with no wicket. The database transaction-start intervals ending at sequences 1191, 1192 and 1193 were 2,447, 2,891 and 2,067 ms, respectively. The commit gap for 1192 therefore included a long start-to-start gap and a change in the time from transaction start to application acknowledgement across the two deliveries. The database and application measure intervals on separate clocks. The benchmark captured no per-delivery scheduler delay, PostgreSQL wait, query duration or event-loop delay. The exact cause cannot be attributed from this evidence.

Five warm `SELECT 1` round trips from the local machine through the production Neon pool ranged from 56.72 to 60.81 ms, with a median of 56.90 ms. Initial connection took 1,547.19 ms. These measurements include the local network path and pooled endpoint overhead. The corresponding Render-to-Neon latency and historical contention at sequence 1192 are unknown.

## Transaction and worker review

| Path | Additional database work inside the delivery transaction |
| --- | --- |
| Ordinary delivery | The common path claims the match row and next sequence, reads the current innings and cycle plus any reserved cycle, looks up players, updates the innings and inserts the ball. A database trigger enqueues commentary. |
| Over completion | One settlement aggregate with a pending-pick existence check, plus one set-based update if there are eligible picks. |
| Innings completion | The same settlement path, one bulk update to cancel remaining pending picks and one summary-job insert by trigger. The first innings also reserves a successor cycle if needed. |
| Cycle completion and rollover | The last ball of the second innings also updates the cycle completion timestamp. The first ball of the next innings or cycle has one innings insert. If the successor cycle was not already reserved, rollover also inserts it. |
| Wicket with push enabled | One wicket outbox insert. The asynchronous push worker claims and sends the notification after commit. Sequence 1192 was a non-wicket. |

The application measures simulator scheduler lateness and time spent acquiring/beginning the transaction, allocating the sequence, running the transaction and publishing. It reports cumulative maxima every five minutes. It has no separate event-loop delay histogram. The simulator uses a dedicated one-connection PostgreSQL pool. HTTP, AI and push operations use the main pool and still share the database and Node process with the simulator. Predictions take a shared lock on the match row that can delay the simulator's update. There is no historical lock trace for the failed delivery.

Push performs three SQL statements on an empty poll, roughly once a second. They process the outbox, delete expired deliveries and attempt to claim eligible deliveries. AI checks feature budgets before SQL and skips the claim when both features are blocked. When eligible but idle, its single claim polls at the simulator interval. Setting 2,000 ms also shortens that empty AI poll interval by 300 ms. There is no evidence that idle polling caused the original outlier. The test leaves both workers and all transactional work in place.

## Local WebSocket benchmark

The [2,000 ms local benchmark](phase-11c1-local-2000-ws.json) used compiled production code, a fresh PostgreSQL 18 database and the existing WebSocket benchmark. It delivered 1,000 of 1,000 messages across 50 clients and 20 balls, including 30 replays. Missing, duplicate and out-of-order counts were all zero. All 10 reconnects succeeded.

| Local measurement | Median | p95 | p99 | Max |
| --- | ---: | ---: | ---: | ---: |
| Transaction-start interval | 2,001 ms | 2,152 ms | 2,152 ms | 2,152 ms |
| Commit acknowledgement interval | 2,002.10 ms | 2,151.82 ms | 2,151.82 ms | 2,151.82 ms |
| Publication interval | 2,002.10 ms | 2,151.82 ms | 2,151.82 ms | 2,151.82 ms |
| Publication to receipt | 2.73 ms | 7.14 ms | 9.62 ms | 11.01 ms |
| Fan-out arrival spread | 4.17 ms | 8.65 ms | 10.50 ms | 10.50 ms |
| Reconnect replay | 30.19 ms | 36.57 ms | 36.57 ms | 36.57 ms |

The maximum publication-to-receipt bound including clock uncertainty was 12.03 ms. There were no intervals over 3,000 ms and no confirmed deliveries over 1,000 ms. These values use a loopback client and PostgreSQL on the test machine. A public comparison requires the post-deploy run.

The [second local WebSocket sample](phase-11c1-local-2000-quiet-ws.json) ran with the other regression suites paused. It also delivered 1,000 of 1,000 messages and recovered all 10 reconnects, with zero missing, duplicate or out-of-order deliveries. The maximum commit acknowledgement interval was 2,157.86 ms and the maximum publication-to-receipt bound was 11.43 ms.

## Longer isolated PostgreSQL runs

The compiled single-instance server ran automatic match cycles at 2,000 ms on fresh local databases, with production AI and push workers using local provider fixtures. The test submitted four predictions and four concurrent duplicates over HTTP. An observer followed the committed WebSocket sequence across two innings transitions and a cycle rollover. It measured adjacent PostgreSQL transaction-start timestamps, server commit acknowledgements and publications independently.

The [first long run](phase-11c1-local-2000-cadence.json) recorded 211 deliveries including 12 wickets and 31 over completions. All four accepted predictions settled and all four duplicates were rejected. Both innings summaries and 212 commentary jobs completed, including the delivery before the observer joined. The push fixture accepted 12 encrypted notifications.

This run failed the limit. Commit acknowledgement gaps at sequences 91 and 100 were 30,748.06 ms and 30,085.77 ms. Both were ordinary deliveries while the regression suites were active on the same machine. The corresponding start-to-start gaps were 1,999 ms and 2,012 ms, and the following transactions showed the long start-to-start gaps. The server recorded scheduler lateness of up to 26,777.37 ms, transaction wall time up to 28,758.73 ms and sequence allocation up to 13.04 ms. The sampled PostgreSQL waits were mostly idle client reads, with some WAL waits. Sampling every ten seconds cannot rule out short lock waits or identify the source of the host stalls.

The first run's commit interval p95 was 2,155.03 ms and publication interval p95 was 2,155.02 ms. The largest commit interval at innings completion was 2,012.52 ms, and the first ball of the next cycle took 2,144.28 ms from the preceding acknowledgement. The longer local failures show that a shorter interval cannot guarantee the limit under a sufficiently long stall.

The [second long run](phase-11c1-local-2000-quiet-cadence.json) recorded 232 deliveries with the other regression suites paused. It covered 12 wickets, 36 over completions, two innings transitions and one cycle rollover. All four predictions settled, all four duplicates were rejected, the push fixture accepted 12 encrypted notifications, and the AI worker completed 232 commentary jobs and two summaries. One commentary job was queued at the final snapshot.

| Second long run | Median | p95 | p99 | Max | Above 3,000 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Transaction-start interval | 2,007 ms | 2,155 ms | 2,161 ms | 2,162 ms | 0 |
| Commit acknowledgement interval | 2,005.97 ms | 2,154.87 ms | 2,161.34 ms | 2,163.99 ms | 0 |
| Publication interval | 2,005.97 ms | 2,154.87 ms | 2,161.34 ms | 2,163.99 ms | 0 |

The largest commit acknowledgement gap at innings completion was 2,161.34 ms. Cycle completion was 2,005.03 ms and the first delivery of the next cycle was 1,999.02 ms. The five-minute report measured a maximum scheduler delay of 98.88 ms, transaction wall time of 205.99 ms and sequence allocation time of 21.09 ms. PostgreSQL's ten-second samples contained only idle client reads. The quieter sample supported deploying 2,000 ms for additional headroom. The single post-deploy benchmark passed with a 2,178.07 ms maximum commit acknowledgement interval and a 544.95 ms maximum publication-to-receipt upper bound. [Public benchmark JSON](phase-11c1-public-ws.json) · [Public comparison](../FINAL_VERIFICATION.md#phase-11c1-corrective-deployment)

The [Linux production build](https://github.com/Kuldeep-Katre2693/krikbuzz-live/actions/runs/51629303857) and [Redis integration](https://github.com/Kuldeep-Katre2693/krikbuzz-live/actions/runs/51629303769) passed on `f34c5d566fc07f2bb2d3a9cd24a7bc3aab2e399f`. Redis CI exercised both compiled instances at 2,000 ms, a Redis restart and deterministic wicket outbox coordination.

Local typecheck, build, lint, Prisma validation, the seven web tests, the browser end-to-end test and the compiled production smoke test passed. The first API run hit an API startup timeout and a Prisma transaction timeout while other suites ran concurrently. The isolated rerun passed all 194 API tests across 15 files. The npm audit reported zero vulnerabilities, and `git diff --check` passed.

## Manual Render rollout

1. Open the existing Krikbuzz Live service in **Environment**. Set `SIMULATOR_INTERVAL_MS` to `2000`.
2. Choose **Save and deploy** to apply the setting to the existing build. If selecting the application revision explicitly, choose **Save only**, then **Manual Deploy → Deploy a specific commit** and select `f86d6bdfb0a972906752e8b91a90e6fa44190476`. [Render environment settings](https://render.com/docs/configure-environment-variables) · [Render manual deploys](https://render.com/docs/deploys#manual-deploys)
3. Keep the existing single Free instance, secrets, build and start commands, and leave `REDIS_URL` unset. This configuration change requires no migration.
4. After the operator confirms the deploy is healthy, run the existing benchmark once with 50 clients, 20 live balls and 10 reconnects. Save the raw result as `phase-11c1-public-ws.json` and compare it with the original public benchmark. Retain any failure.

```powershell
npm.cmd run test:load:ws -- --url wss://krikbuzz-live-508a.onrender.com/ws --clients 50 --balls 20 --reconnect 10
```

The 300 ms adjustment adds nominal scheduling headroom. It raises the theoretical delivery and commentary-job creation rate by 15% during continuous operation. AI request caps and Free-tier sleep still apply.
