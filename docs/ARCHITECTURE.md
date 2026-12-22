# Architecture

```text
React client → REST API → Express → Neon PostgreSQL
React client → WebSocket connection → WebSocket hub

Ball simulator → PostgreSQL transaction → committed ball → WebSocket fanout
                                                        ↳ asynchronous AI commentary
```

## Frontend

React and Vite serve the development page with feed status, fan sign-in, prediction controls, and standings. The client uses relative API URLs and a same-origin `ws` or `wss` connection. Vite proxies `/api` and WebSocket upgrades on `/ws` during development. The feed hook holds the last applied ball and cursor together, skips duplicates, reconnects on gaps, and uses capped exponential backoff with jitter. The cursor starts at zero on a fresh mount. Shared TypeScript types, Zod schemas, and constants live in `packages/shared`.

## API

Express handles HTTP routes and has a central error handler. The health route reports process liveness. Auth routes validate strict shared Zod schemas and hash passwords with bcrypt. Bearer middleware verifies the JWT and reads the current user and role from PostgreSQL. Role middleware enforces permissions on the server, including fan-only prediction writes and private prediction history.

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

The first innings ends at 120 legal balls or 10 wickets. The next delivery opens the chase with a target of first innings runs plus one. The chase ends at the target or either innings limit. When innings one ends, the delivery transaction reserves a cycle with the next ordinal and no innings. The finished cycle remains current until the next delivery creates innings one and the first ball in that reserved cycle atomically. Bootstrap takes the match row lock to restore a missing reservation when upgrading an existing chase. Earlier innings and balls remain available, and the public ID and sequence counter carry through every cycle.

The API starts the timer explicitly after bootstrap, attempts the first automatic tick before accepting requests, and waits for an active tick before disconnecting PostgreSQL. Automatic simulation defaults to 2300 ms and uses the database clock and a conditional update of `nextAutoAt` to claim the next slot. If a competing instance already claimed the slot, the timer retries after a short delay. Manual simulation takes the same write lock and leaves the automatic schedule intact. After a restart the next tick reads PostgreSQL and continues the persisted score and sequence.

Public REST endpoints are `GET /api/matches` for `{matches:[...]}` and `GET /api/matches/:id/balls?since=<seq>` for `{balls:[...]}` ordered strictly after the cursor. Admin Bearer authentication protects `POST /api/matches/:id/simulate`, which returns HTTP 201 and `{ball:{...}}` after commit.

## Predictions and leaderboard

The challenge specifies three buckets, one prediction per fan before the over, an over-start lock, scoring after the over, and live standings. See [API examples](../README.md#predictions-and-leaderboard) for the application responses.

### Window and locking

The shared scoring engine uses `floor(legalBallsBeforeDelivery / 6) + 1` for the 1-based over number. The latest delivery's stored over distinguishes an unstarted over from one opened by an extra. At score `7.0`, over 8 is eligible until a delivery commits for it, after which over 9 is eligible. `GET /api/matches/:id/prediction-window` exposes the current cycle's eligible `target`. Once innings one ends, that target is innings two, over 1, for the regular delivery interval. During over 20 or after a completed cycle the current target can be `null`.

The snapshot also exposes `upcomingCycle` when a successor is reserved. Its opener remains eligible from the end of innings one until the successor's first delivery commits. The chase can end on its first delivery without invalidating the reserved cycle. An explicitly supplied `cycleId` must match the active or reserved cycle, and the reserved cycle accepts only innings 1, over 1. Before the end of innings one, any prediction for a future cycle is rejected.

A fan write validates the shared request schema and uses the user from the verified Bearer token. A Read Committed Prisma transaction acquires `SELECT … FOR SHARE` on the public `Match` row. Fan requests can hold that shared lock together. The simulator's sequence-allocating update conflicts with all shared holders. The next statement reads the committed cycle, innings, and most recent delivery. It rejects stale cycles, started or finished overs, and invalid targets before inserting. The database unique key on `(userId, matchCycleId, innings, over)` handles duplicate submissions. If the delivery commits first, the waiter observes the delivery and returns 409. If the prediction commits first, the delivery can proceed with that pick already persisted.

The prediction holds a foreign key to its cycle, which provides the public match ID, and a foreign key to its fan. The cycle/status/innings/over index serves both pending settlement and settled leaderboard aggregation. An index on user and creation order serves private history. An innings/over index supports summing persisted deliveries.

### Settlement and recovery

When the scoring engine applies the sixth legal ball or completes the innings, the delivery transaction sums `runsOffBat + extras` over the recorded over, including the new ball. It assigns the actual bucket and updates matching `PENDING` predictions with points and a settlement timestamp. The pure scoring functions award 10 for an exact match, 3 for an adjacent bucket in either direction, and 0 otherwise. The [scoring matrix](../README.md#predictions-and-leaderboard) covers all combinations.

An innings that ends early settles its last played over, even if the winning delivery was an extra and the over has no legal balls. An innings completion cancels its still-pending unplayed picks. The match-ending delivery cancels any remaining pending picks in the finishing cycle, leaving reserved-cycle picks pending for their own opener. Cancellations retain null actual results and zero points and record the resolution time in `settledAt`. Rows already settled or cancelled are outside subsequent settlement updates. A failure rolls back the ball, sequence, score, and prediction changes. After a restart, the database retains each committed settlement and pending picks remain eligible for settlement on the appropriate future delivery.

### Leaderboard snapshots and events

PostgreSQL aggregates settled predictions by fan across all cycles for the requested public match. Ranking uses descending points, descending exact picks, and ascending user ID with PostgreSQL's `C` collation. The result includes fans whose settled predictions earned zero points and selects only ID, name, and standings fields. Ranking and the ball revision come from the same SQL snapshot.

After the commit callback publishes the ball, the hub schedules prediction snapshots separately. It sends a public window snapshot when a delivery opens a window, completes an over, or ends an innings. A settlement that affects standings triggers a single asynchronous leaderboard read for subscribers of that match. The hub coalesces updates while a standings read is in flight. Wire shapes follow the shared schemas.

```json
{"type":"prediction-window","matchId":"demo","cycleId":"cycle-id","asOfBallSeq":43,"target":{"innings":1,"over":9},"upcomingCycle":null}
{"type":"leaderboard","matchId":"demo","asOfBallSeq":48,"leaderboard":[{"userId":"fan-id","name":"Asha","rank":1,"totalPoints":10,"settledPredictions":1,"exactPredictions":1}]}
```

`asOfBallSeq` lets clients reject stale snapshots. Snapshot events leave `Match.latestSeq` and each socket's replay cursor alone. They may arrive while ball replay is catching up. After connecting or reconnecting, the browser fetches both public snapshots from REST and refreshes the signed-in fan's private picks. Realtime events carry no private picks and have no replay log.

### Phase 5 assumptions

- The brief leaves over numbering and eligibility details open. The bootstrap opener is available before the first delivery in manual mode. The chase opener has its regular innings break, and the reserved cycle's opener has the entire chase.
- The brief leaves leaderboard scope and ties open. Phase 5 uses cumulative standings with unique ordinal ranks and an unpaginated result.
- The frontend sends the selected `cycleId` from the window. A three-field request is evaluated against the cycle current when the lock is acquired. The reserved opener requires its own `cycleId`.
- API processes sharing a demo should run the same version. Builds predating reservations expect every cycle to already have innings.

### Phase 5 verification

The stabilization regression passed 120 tests on isolated Neon with zero skips. The race tests use database triggers and observe the actual lock wait before releasing either transaction. When a prediction held the row first, another fan committed through a shared lock and the delivery waited. When the first ball held the row first, the waiting submission returned 409. A forced database error during settlement rolled back the closing ball, points, and sequence, and no realtime update was published.

Rollover tests cover the same fan predicting over 1 in consecutive cycles, an early chase finish cancelling only unplayed picks from its own cycle, and an opening wide or no-ball locking the new cycle's opener at zero legal balls. They also check the committed sequence, stale cycle rejection, startup recovery, and cumulative standings. Prisma reports all three migrations applied and no schema drift on the configured Neon development database. See [benchmark results](../README.md#load-verification).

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
