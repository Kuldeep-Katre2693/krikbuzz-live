# Architecture

```text
React client → REST API → Express → Neon PostgreSQL
React client → WebSocket connection → WebSocket hub

Ball simulator → PostgreSQL transaction → committed ball → WebSocket fanout
                                                        ↳ asynchronous AI commentary
```

## Frontend

React and Vite serve the health and connection-status page. The client uses relative API URLs and a same-origin `ws` or `wss` connection. Vite proxies `/api` and WebSocket upgrades on `/ws` during development. The hook holds the last applied ball and cursor together, skips duplicates, reconnects on gaps, and uses capped exponential backoff with jitter. The cursor starts at zero on a fresh mount. Shared TypeScript types, Zod schemas, and constants live in `packages/shared`.

## API

Express handles HTTP routes and has a central error handler. The health route reports process liveness. Auth routes validate strict shared Zod schemas and hash passwords with bcrypt. Bearer middleware verifies the JWT and reads the current user and role from PostgreSQL. Role middleware enforces permissions on the server. Later phases add prediction locking, rate limits, and moderation.

## PostgreSQL

Neon hosts PostgreSQL. The initial migration creates the user table and its role enum, enforces normalized unique email addresses, and defaults new users to fan. Express reuses one Prisma client with the PostgreSQL driver. The runtime uses the pooled connection and migrations use the direct connection.

## WebSocket architecture

The Express HTTP server handles native WebSocket upgrades at `/ws?matchId=demo&since=0`. The shared `BallEvent` schema defines individual wire messages and the REST replay representation. Public viewers can subscribe without a token. The hub rejects invalid paths and subscriptions before upgrade and closes sockets that send inbound data. The inbound payload limit is 1 KiB.

Both simulation paths use one transaction and one post-commit callback. The database lock allocates sequence numbers in commit order. Asynchronous notification callbacks can reach the hub in a different order. Each subscribed match keeps a dispatch cursor and its newest notification. A contiguous publication fans out immediately with one serialization and no database read. For a gap, the hub reads committed rows from PostgreSQL in ascending batches and then resumes dispatch. A duplicate notification at or below the dispatched or pending sequence adds no work.

A viewer registers in replay mode before reading the committed high-water sequence. While it catches up, fan-out raises its target watermark, so the hub needs only a cursor and a target per viewer. Replay reads at most 128 balls per batch and queues each ball individually. After every batch it checks the latest target again. The last cursor check and switch to live happen synchronously. This keeps a concurrent publication from slipping between the final replay check and live mode. A live delivery already covered by replay is skipped. A live connection that encounters a gap returns to replay mode. A database read failure closes the affected connection so the client can retry from its last processed sequence.

The hub sends ping frames every 30 seconds and terminates clients that miss the next heartbeat. A send that would push pending output above 1 MiB terminates that socket. Closed sockets are removed and shutdown clears the timer and closes viewers with code 1001. The browser reconnects with its last applied sequence to retrieve any deliveries still in transit at disconnect.

To demonstrate the handoff, start one client and record its last sequence. Disconnect it for several deliveries, then reconnect with that cursor. The first received ball has sequence `cursor + 1`. The subsequent balls match the REST history through the catch-up point and then continue live on the same connection. The deterministic integration test pauses a replay page while committing a new ball and checks that the new ball arrives once, in order.

## Simulator

Startup bootstraps the fictional Nagpur Strikers and Mumbai Blazers rosters and the first `demo` cycle. A transaction-level advisory lock serializes bootstrap across processes. Startup leaves the score and sequence of an existing demo intact.

`Team` and `Player` hold the rosters. `Match` holds the public ID, sequence counter, and next automatic delivery time. `MatchCycle` and `Innings` track the game, score, target, batting order positions, and free-hit state. `Ball` records the participants, outcome, dismissal, and post-delivery score. Ball history supports deriving batter runs, boundaries, balls faced, bowler runs conceded, legal balls, and wickets.

An atomic update increments `Match.latestSeq` and locks the match row until the transaction finishes. At Read Committed isolation, competing writers wait for the same row and apply their delivery to the new state. The transaction also writes the ball and updates the innings and cycle. A rollback rolls back sequence allocation too. A unique index on `(matchId, seq)` enforces uniqueness and serves ordered replay. The current cycle and innings use indexes on their parent ID and number. The summary endpoint reads those records from one database snapshot.

Outcome selection and score application are separate. A wide or no-ball adds one extra and keeps the legal-ball count. Odd bat runs swap the batters, and the end of an over swaps them again. A bowled wicket brings in the next batter. A no-ball makes the next legal delivery a free hit, during which the simulator cannot generate a bowled wicket. Five bowlers rotate at over boundaries. Both `over` and `ballInOver` are 1-based in the API. Illegal deliveries repeat the upcoming legal position. Display overs use the quotient and remainder of legal balls divided by six. Run rate uses `runs * 6 / legalBalls`, rounded to two decimals, and returns 0 before any legal delivery.

The first innings ends at 120 legal balls or 10 wickets. The next delivery opens the chase with a target of first innings runs plus one. The chase ends at the target or either innings limit. The finished cycle remains current until the next delivery opens a fresh cycle. Earlier innings and balls remain available, and the public ID and sequence counter carry through every cycle.

The API starts the timer explicitly after bootstrap, attempts the first automatic tick before accepting requests, and waits for an active tick before disconnecting PostgreSQL. Automatic simulation defaults to 2500 ms and uses the database clock and a conditional update of `nextAutoAt` to claim the next slot. If a competing instance already claimed the slot, the timer retries after a short delay. Manual simulation takes the same write lock and leaves the automatic schedule intact. After a restart the next tick reads PostgreSQL and continues the persisted score and sequence.

Public REST endpoints are `GET /api/matches` for `{matches:[...]}` and `GET /api/matches/:id/balls?since=<seq>` for `{balls:[...]}` ordered strictly after the cursor. Admin Bearer authentication protects `POST /api/matches/:id/simulate`, which returns HTTP 201 and `{ball:{...}}` after commit.

### PostgreSQL driver warning

With Prisma and `@prisma/adapter-pg` 7.10.1 and `pg` 8.23.1, the match summary's single awaited `findMany` loads several relations concurrently inside Prisma on the transaction's pinned client. A local reproduction with `--trace-deprecation --enable-source-maps` emitted the warning on the summary query. Bootstrap and a control transaction with two sequentially awaited queries completed without the warning. The application awaits each operation in its interactive transactions. The warning originates in Prisma's relation loading and concerns a behavior scheduled for removal in pg 9. [Prisma issue #30925](https://github.com/prisma/orm/issues/30925)

```text
pg/lib/client.js:780:7                  Client.query
@prisma/adapter-pg/dist/index.mjs:645:40  PgTransaction.performIO
@prisma/adapter-pg/dist/index.mjs:595:41  PgTransaction.queryRaw
query-interpreter.ts:202:18             callback
tracing.ts:80:12                        withQuerySpanAndEvent
query-interpreter.ts:592:12             #withQuerySpanAndEvent
query-interpreter.ts:200:39             fn
query-interpreter.ts:515:14             #withChunkTransaction
query-interpreter.ts:196:21             interpretNode
query-interpreter.ts:304:52             interpretNode
```

## AI worker

After persistence, hand off commentary generation asynchronously so provider latency and failures cannot delay ball delivery. Supply committed match data to Groq for commentary and Ask the Match. Use verified statistics and handle unavailable data explicitly.

## Future Redis scaling

Live publication is scoped to one API process. A deployment with several processes needs a shared publication channel for fans to hear commits made on another instance. Redis pub/sub can carry post-commit notifications later. PostgreSQL will still provide ordering recovery and replay. Future event types can use separate dispatch APIs and leave the ball cursor unchanged.

## Deployment

Serve the built web assets and route `/api` and `/ws` through the same public origin. Choose an API host that supports a long-running Node process and WebSocket upgrades. Supply server-only environment variables through the host's configuration and use HTTPS and WSS in production.

## Source-of-truth rules

PostgreSQL is authoritative for committed deliveries, sequences, and other durable match data. Client state and WebSocket messages reflect those records. AI output is derived commentary and cannot change match facts.
