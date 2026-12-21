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
