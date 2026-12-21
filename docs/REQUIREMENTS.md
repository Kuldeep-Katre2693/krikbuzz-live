# Challenge requirements

Krikbuzz Live is a real-time cricket match centre for a full-stack developer evaluation. The submission deadline is December 27, 2026. The public demo match ID is always `demo`.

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

## Mandatory requirements M1–M7

The supplied brief references M1–M7 and G1–G2 without providing the official wording or numbering. The following is a working mapping of the supplied feature requirements. Confirm it against the original challenge before implementing downstream phases.

| ID (provisional) | Requirement represented in the brief |
| --- | --- |
| M1 | Support signup and login, use bearer authentication, and enforce roles on the server. |
| M2 | Provide the public `demo` match and a cricket simulator with persistent deliveries and an admin-only simulation endpoint. |
| M3 | Stream deliveries to the live match centre and replay missed balls in sequence on reconnect. |
| M4 | Accept over predictions in the defined buckets, lock predictions on the server, and expose a leaderboard. |
| M5 | Provide fan chat with server-side moderation and rate limiting. |
| M6 | Generate AI commentary asynchronously using verified match data. |
| M7 | Answer Ask the Match questions using verified match data without inventing statistics. |

## Good-to-have requirements G1–G2

| ID (provisional) | Requirement represented in the brief |
| --- | --- |
| G1 | Progressive web app support. |
| G2 | Push notifications. |

## Phase 1 scope

Deliver the TypeScript npm monorepo, Express health API, React health indicator, shared contract, PostgreSQL Prisma configuration, tests, and project documentation. Use Neon for hosted PostgreSQL when persistence is introduced. All remaining API endpoints, simulation, scoreboard, sequence allocation, WebSockets, predictions, leaderboard, chat, moderation, Groq, Ask the Match, Redis, PWA support, and push notifications belong to later phases. Phase 1 uses no Docker configuration.
