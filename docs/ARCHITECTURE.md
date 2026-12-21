# Architecture

```text
React client → REST API → Express → Neon PostgreSQL
React client → WebSocket connection → WebSocket hub

Ball simulator → PostgreSQL transaction → committed ball → WebSocket fanout
                                                        ↳ asynchronous AI commentary
```

## Frontend

React and Vite serve the health page now and will host the match centre. The client uses relative API URLs. Vite proxies `/api` to Express during development. Shared TypeScript types, Zod schemas, and constants live in `packages/shared`.

## API

Express handles HTTP routes and has a central error handler. The health route reports process liveness. Auth routes validate strict shared Zod schemas and hash passwords with bcrypt. Bearer middleware verifies the JWT and reads the current user and role from PostgreSQL. Role middleware enforces permissions on the server. Later phases add prediction locking, rate limits, and moderation.

## PostgreSQL

Neon hosts PostgreSQL. The initial migration creates the user table and its role enum, enforces normalized unique email addresses, and defaults new users to fan. Express reuses one Prisma client with the PostgreSQL driver. The runtime uses the pooled connection and migrations use the direct connection.

## WebSocket architecture

The future hub uses native WebSockets through `ws`. Subscribe to a match, replay persisted balls after the client's last `seq`, and buffer live events during catch-up. Release buffered balls in sequence order after replay, removing duplicate sequences at the handoff.

## Simulator

The simulator will write each delivery and its sequence in a PostgreSQL transaction. Publish committed deliveries in sequence order. Preserve the sequence across process restarts and new cycles of the public `demo` match. Restrict simulation controls to admins.

## AI worker

After persistence, hand off commentary generation asynchronously so provider latency and failures cannot delay ball delivery. Supply committed match data to Groq for commentary and Ask the Match. Use verified statistics and handle unavailable data explicitly.

## Future Redis scaling

A single API instance can initially fan out locally. Redis may be added for multi-instance WebSocket pub/sub. Replay will still read PostgreSQL. Phase 1 requires no Redis.

## Deployment

Serve the built web assets and route `/api` and the future `/ws` through the same public origin. Choose an API host that supports a long-running Node process and WebSocket upgrades. Supply server-only environment variables through the host's configuration and use HTTPS and WSS in production.

## Source-of-truth rules

PostgreSQL is authoritative for committed deliveries, sequences, and other durable match data. Client state and WebSocket messages reflect those records. AI output is derived commentary and cannot change match facts.
