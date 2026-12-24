# Realtime scaling with Redis

Krikbuzz Live can run as one backend with its in-process event bus or as two independent backends sharing PostgreSQL and Redis. The public Render deployment uses the single-instance configuration. The Redis integration workflow uses disposable services on a standard GitHub-hosted Linux runner.

## Event flow

- PostgreSQL locks the demo match row during sequence allocation. The same row guards the next automatic delivery time, so multiple simulators can compete for the next turn. Ball writes and prediction settlement commit in the same transaction. The simulator keeps its reserved database connection on each backend.
- After commit, the backend publishes the ball and any prediction-window or leaderboard invalidation through its event bus. Each backend serves its own WebSocket connections and reads the current leaderboard from PostgreSQL when invalidated. Chat is published after moderation and persistence. AI commentary and summaries are published after the worker's lease-checked database update. Worker leases and AI request reservations also coordinate through PostgreSQL.
- With Redis enabled, the publisher handles its own events immediately and sends a versioned notification to the deployment's Redis channel. It ignores its subscription echo. Subscribers validate the envelope and remember a bounded number of recent event IDs. The hub checks sequence and snapshot revisions before sending. Both backends use the original publisher's process clock stamp so measured latency on the remote path includes the Redis hop. REST history and replay keep their original fields.

## Outage behavior

Redis Pub/Sub is an at-most-once transport. Each backend serves local events and polls PostgreSQL for the latest committed delivery for each match with active sockets. A sequence gap triggers a bounded PostgreSQL catch-up. When Redis is healthy, a polling pass gives in-flight notifications a grace period. While Redis is degraded, the next poll can start recovery immediately. A dropped chat or AI notification can be recovered from the existing REST snapshots and history. When Redis recovers, the server closes WebSockets with code `1012` to trigger ordered ball replay and snapshot refresh. A publisher that recorded lost events also requests a refresh from peers.

A process crash between commit and publication is recoverable for balls through database polling. Other event types are visible in PostgreSQL through REST, and a reconnect refreshes their snapshots. Redis Pub/Sub does not offer a durable cursor for those events. The publisher disables offline queuing, bounds commands and payload sizes, and the WebSocket server caps pending output at 1 MiB per viewer. Client reconnects use jitter and their last ball sequence.

`GET /api/health` remains the liveness check. `GET /api/realtime` reports `transport` and `status` for the responding backend and returns HTTP 503 when its configured Redis path is degraded. This reports broker connectivity and subscription readiness per backend. Check both instances to verify multi-instance distribution. [Redis Pub/Sub delivery semantics](https://redis.io/docs/latest/develop/pubsub/) · [Node Redis production behavior](https://redis.io/docs/latest/develop/clients/nodejs/produsage/)

## Configuration

Install with `npm ci --include=dev` and build with `npm run build`. For two compiled servers, set the same migrated `DATABASE_URL` and `JWT_SECRET` on both, and use different ports. Enable both simulators to exercise PostgreSQL coordination. Apply the existing migrations to a new database as usual. Phase 10A adds no schema migration.

| Environment variable | Purpose |
| --- | --- |
| `REDIS_URL` | Optional. Both backends use the same Redis service. Supports `redis://` and `rediss://`. Use TLS for remote Redis endpoints and keep the URL server-side. Leaving it unset uses the local bus. |
| `REDIS_CHANNEL_NAMESPACE` | Optional. Default `demo`. Use the same namespace for both backends and a distinct namespace for each isolated deployment sharing the broker. Redis Pub/Sub channels span its logical databases. |
| `PORT` | Give each process a distinct port when running on one host. |

The channel is `krikbuzz-live:<namespace>:events:v1`. Apply restrictive Redis network access and credentials for any shared deployment. The Render Free Blueprint does not provision a broker.

## Reproduce the integration test

Use the [Redis multi-instance integration workflow](../.github/workflows/redis-integration.yml) for a genuine Redis 7.4 and PostgreSQL 17 run without installing Docker on Windows. GitHub Actions provides isolated service containers and sets the fixture variables. The two Node processes run the compiled application. Only Groq is substituted with deterministic test responses. The workflow stops and restarts its Redis container and records the benchmark in the job log. [GitHub Actions service containers](https://docs.github.com/en/actions/tutorials/use-containerized-services/use-docker-service-containers)

With equivalent disposable Docker services on a Linux machine, use a fresh `krikbuzz_redis_ci` database and the container ID of the test Redis service:

```bash
npm ci --include=dev
export REDIS_TEST_DATABASE_URL=postgresql://postgres:fixture@127.0.0.1:5432/krikbuzz_redis_ci
export REDIS_TEST_URL=redis://127.0.0.1:6379
export REDIS_TEST_CONTAINER_ID=<disposable-redis-container-id>
NODE_ENV=production DATABASE_URL_UNPOOLED="$REDIS_TEST_DATABASE_URL" npm run db:migrate
npm run build
npm run test:redis
```

To benchmark a running pair, use the existing WebSocket load command with a second origin. Half of the clients start on each backend. The reconnecting clients switch backends. Clock synchronization runs against both origins, and intervals spanning two publishing processes include both offset bounds.

```bash
npm run test:load:ws -- --url ws://127.0.0.1:3000/ws --peer-url ws://127.0.0.1:3001/ws --clients 50 --balls 20 --reconnect 10
```

## Verified results

On the Ubuntu runner, 25 viewers started on each of two compiled Node processes. All 1,000 expected deliveries arrived across 20 consecutive balls with zero missing, duplicate, or out-of-order deliveries. Both backends originated deliveries. The benchmark recorded 970 live latency samples, including 485 deliveries that crossed Redis to the other backend. All 10 reconnecting viewers switched backends and received all 30 missed balls. [Integration run](https://github.com/Kuldeep-Katre2693/krikbuzz-live/actions/runs/51393086208)

| Measurement | Median | p95 | p99 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Publication to client receipt | 1.79 ms | 4.74 ms | 6.81 ms | 7.06 ms |
| Fan-out arrival spread | 2.22 ms | 4.22 ms | 6.47 ms | 6.47 ms |
| Reconnect to replay completion | 18.42 ms | 22.97 ms | 22.97 ms | 22.97 ms |
| PostgreSQL transaction-start interval | 2,335 ms | 2,449 ms | 2,449 ms | 2,449 ms |
| Commit acknowledgement interval | 2,331.54 ms | 2,448.96 ms | 2,448.96 ms | 2,448.96 ms |
| Publication interval | 2,331.56 ms | 2,448.97 ms | 2,448.97 ms | 2,448.97 ms |

Server-minus-client clock offsets were +0.16 ms and +0.11 ms. The best round-trip samples were 0.88 ms and 1.44 ms, with offset uncertainty of ±0.44 ms and ±0.51 ms. All 24 synchronization samples were valid. The largest receipt upper bound was 7.57 ms. The largest commit-interval upper bound was 2,449.91 ms across 19 intervals.

One prediction settled once. Both viewers saw its leaderboard update, chat reached both backends in both directions, and commentary and an innings summary reached both viewers. Across the two AI workers, 28 commentary jobs and one summary completed with one attempt each. PostgreSQL recorded three accepted Ask reservations and four moderation reservations, and denied the three Ask requests above the test allocation.

During the Redis stop, both backends returned HTTP 503 from the realtime status endpoint. Viewers continued receiving ordered balls through PostgreSQL. After restart, viewers replayed across backends, recovered chat from history, and received new Redis notifications. Stopping the active simulator process left the other simulator advancing, and the database ended with 29 contiguous ball sequences.

A separate single-instance Windows run using the local bus also delivered all 1,000 expected deliveries and recovered all 30 missed balls across 10 reconnects. Its largest receipt upper bound was 18.56 ms and its longest commit acknowledgement interval was 2,316.65 ms. Both tests ran on isolated databases. The public Render deployment continues to use the single-instance architecture.

## Capacity beyond two backends

The proposal below targets 100,000 simultaneous viewers of one match. The public test used 50 clients on one Render Free instance. The Redis integration ran on isolated GitHub Actions services with two API processes. There is no 100,000-client measurement.

| Bottleneck | Likely pressure | Design for higher traffic |
| --- | --- | --- |
| Connections and gateway memory | Each socket uses TLS state, a file descriptor, heartbeat work and an output buffer. The 1 MiB current buffer cap across 100,000 sockets would allow roughly 98 GiB of queued bytes in aggregate in the worst case. Socket and process overhead is additional. | Split viewers across regional WebSocket gateways. Measure memory and CPU per socket and per delivery with realistic slow receivers. Set per-gateway connection, upgrade and total buffer budgets, and drain gradually before a rollout. |
| Outbound bandwidth | At one delivery per two seconds, a 600-byte wire payload sent to 100,000 viewers requires about 30 MB/s or 240 Mb/s across gateways before framing, TLS, heartbeats, chat and replay. This payload size is illustrative. | Serialize each common event once per gateway, serve static assets from a CDN, and budget peak rather than average egress. Alert on socket send queues, disconnects and regional latency. |
| Transaction serialization | One match row serializes sequence allocation, prediction locking and settlement. More gateways increase read and fan-out capacity while writes to that match still serialize. | Keep PostgreSQL authoritative. Run one effective writer per match with failover and retain transactional sequence and settlement. Partition independent matches if the product adds them. Materialize a committed scorecard and leaderboard snapshot for reads. |
| Database connection limits | The existing backend may use a main pool of six and a reserved simulator connection. Twenty identical instances could open up to 140 app connections. Concurrent REST refreshes, per-gateway leaderboard reads and polling amplify demand. | Set a global database connection budget, use a pooler, and keep simulator and background work off gateway connection pools where possible. Cache public snapshots by match and committed sequence. Use primary-consistent reads for authoritative replay and writes. |
| Replay bursts | If 100,000 viewers each miss 30 deliveries, recovery sends three million extra messages. Reading the same range independently on every socket increases database load. | Share a bounded recent-event cache and coalesce replay reads within each gateway. For long gaps, use a durable replay source backed by PostgreSQL. Keep the last applied sequence authoritative and deliver missing events in order before live events. Use jitter and admission limits to spread reconnects. |
| Redis distribution | A shared Pub/Sub channel replicates messages to each subscribed gateway. Redis outages can synchronize catch-up reads. Pub/Sub alone cannot recover lost messages. | Subscribe by match or regional shard, keep broker connectivity private with TLS and scoped ACLs, and add a durable read path for committed sequences. Measure channel lag and recovery, and stagger reconciliation across fleets. |
| AI quotas | Commentary and summaries need one job per eligible event regardless of viewer count. Ask and moderation can rise sharply with the number of active fans. The configured provider limits are shared. | Generate once and distribute the stored result. Keep per-feature budgets, asynchronous work and grounded deterministic score text. Bound interactive admission to the actual quota and retain fail-closed moderation. |

Capacity work should start with per-gateway connection, egress and replay measurements, then add regional gateways with a fixed database connection budget. Load tests should include warm broadcast, slow clients, process restart, broker loss and synchronized reconnects. The estimates above describe where to measure first.
