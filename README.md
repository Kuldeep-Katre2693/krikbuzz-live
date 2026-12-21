# Krikbuzz Live

Krikbuzz Live is a real-time cricket match centre being built for a full-stack developer evaluation. The Express API serves health, authentication, and live demo match data over REST. React currently shows the API health indicator.

React and Vite use a relative `/api/health` URL, proxied to Express in development. The shared TypeScript workspace defines the health and auth contracts. Express uses Prisma and Neon PostgreSQL for accounts.

## Prerequisites

- Node.js 22.18+ on the 22.x line, or Node.js 24.x
- npm 10 or later and Git
- PowerShell and VS Code for the Windows development workflow
- A Neon PostgreSQL development branch

## Setup on Windows

```powershell
npm.cmd install
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Open **Connect** in the Neon Console and select the development branch, database, and role. In the root `.env`, set `DATABASE_URL` to the pooled string and `DATABASE_URL_UNPOOLED` to the direct string for the same database. Keep the TLS options supplied by Neon. Prisma 7 reads the direct URL from its CLI config and falls back to `DATABASE_URL` if the direct entry is blank. If you have only one URL, use a direct connection for migrations. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)

Set `JWT_SECRET` to a securely generated random secret of at least 32 bytes. The server checks it at startup. `PORT` defaults to 3000. AI settings are reserved for later phases.

## Database setup

Run this from the repository root after configuring the development branch:

```powershell
npm.cmd run db:migrate
```

The migrations add the user table and cricket data model. API startup creates the `demo` match with two fictional eleven-player rosters, Nagpur Strikers and Mumbai Blazers. Use `npm.cmd run db:seed` after setting `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_NAME` in the server environment. The command creates or updates that email as an admin, including its password. Use a separate account for administrative work.

## Authentication

| Endpoint | Request | Success |
| --- | --- | --- |
| `POST /api/auth/signup` | JSON with `email`, `password`, `name` | 201 with `{token,user}`; signup creates a fan |
| `POST /api/auth/login` | JSON with `email`, `password` | 200 with `{token,user}` |
| `GET /api/auth/me` | `Authorization: Bearer <token>` | 200 with the current public user |

The public user has `id`, `email`, `name`, and `role`. Email matching trims whitespace and lowercases the address. Passwords must have at least 8 characters and at most 72 UTF-8 bytes. JWTs expire after one hour. The API checks the current role in PostgreSQL before authorizing a request. Users must sign in again after a role change.

## Demo match

| Endpoint | Success |
| --- | --- |
| `GET /api/matches` | Public. HTTP 200 with `{matches:[...]}`, including teams, status, cycle, innings, score, target, and latest sequence |
| `GET /api/matches/:id/balls?since=<seq>` | Public. HTTP 200 with `{balls:[...]}` containing every ball after the cursor in ascending sequence order. The cursor defaults to 0 |
| `POST /api/matches/:id/simulate` | Admin Bearer token required. HTTP 201 with `{ball:{...}}` for one server-generated delivery. Send an empty body |

Malformed replay cursors return 400. Unknown matches return 404. Manual simulation returns 401 without valid authentication and 403 for authenticated fans.

The scheduled simulator starts after API initialization when `SIMULATOR_ENABLED=true`, which is the default. `SIMULATOR_INTERVAL_MS` defaults to 2500 and accepts integers from 1 through 3000. Set `SIMULATOR_ENABLED=false` to run in manual mode. PostgreSQL commits the delivery, score, and next sequence together. The persisted schedule coordinates automatic simulation across API processes.

Wides and no-balls add runs and preserve the legal-ball count. That count determines over display and run rate. Each cycle has a first innings and a chase, with a 20-over and 10-wicket limit per innings. The chase can finish early by reaching the first innings score plus one. The following delivery starts a new cycle. The public match stays `demo` and sequences increase across cycles and API restarts. WebSocket fan-out and reconnect replay are Phase 4. See [architecture](docs/ARCHITECTURE.md).

## Development

```powershell
npm.cmd run dev
```

Open the URL Vite prints, normally `http://localhost:5173`. The Express health endpoint is `http://localhost:3000/api/health` with the default port. On systems where PowerShell permits the npm wrapper, `npm` also works.

## Verification and build

```powershell
npm.cmd run typecheck
npm.cmd run test
npm.cmd run build
npm.cmd run lint
npm.cmd run prisma:validate
```

To include the live PostgreSQL tests, set `TEST_DATABASE_URL` to a migrated development or test database and run `npm.cmd run test`. If you use a pooled URL for test requests, set `TEST_DATABASE_URL_UNPOOLED` to the direct URL for the same database. The database role needs permission to create a schema. The auth suite cleans up its fixture accounts. The match suite applies migrations in a fresh schema and removes it after the run. The tests control when automatic simulation runs. Unit and in-memory API tests run without a database URL.

The build produces compiled JavaScript for the API and shared package and static files in `apps/web/dist`. Run `npm.cmd run start -w @krikbuzz/api` to start the compiled API. Serve the web assets with a host that routes `/api` to Express.

## Repository structure

- `apps/api/` holds Express, the simulator, automated tests, and Prisma configuration.
- `apps/web/` holds the Vite app and health page.
- `packages/shared/` holds the shared API contracts.
- `docs/` holds the [challenge requirements](docs/REQUIREMENTS.md), [architecture](docs/ARCHITECTURE.md), and [implementation plan](docs/IMPLEMENTATION_PLAN.md).
- `AGENTS.md` records permanent project rules.

## Status and roadmap

Phase 3 adds persistent cricket scoring, the always-live demo simulator, and the match REST endpoints. Phase 4 adds WebSocket fan-out and reconnect replay. Later phases cover predictions and leaderboard, fan chat, AI, frontend integration, deployment, bonus features, and the final audit.
