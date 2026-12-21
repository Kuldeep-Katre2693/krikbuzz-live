# Krikbuzz Live

Krikbuzz Live is a real-time cricket match centre being built for a full-stack developer evaluation. The current foundation serves a React health page backed by an Express API.

React and Vite use a relative `/api/health` URL, proxied to Express in development. A shared TypeScript workspace defines the response contract. The API workspace contains Prisma's PostgreSQL configuration for Neon. PostgreSQL will be authoritative for persisted match data.

## Prerequisites

- Node.js 22.18+ on the 22.x line, or Node.js 24.x
- npm 10 or later and Git
- PowerShell and VS Code for the Windows development workflow
- A Neon PostgreSQL project for later database-backed phases

## Setup on Windows

```powershell
npm.cmd install
Copy-Item .env.example .env
```

To configure Neon, open your project in the Neon Console and choose **Connect**. Select the branch, database, and role, then copy the connection string. Manually paste it on the `DATABASE_URL=` line in the root `.env`, including the connection options Neon supplies. Use the pooled connection for application traffic. Use a direct connection for future migration work. Keep the connection string in your server environment. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)

The health route, tests, and schema validation run without Neon credentials. The optional `PORT` sets the API port and Vite proxy target. It defaults to 3000. Leave `JWT_SECRET`, `GROQ_API_KEY`, and `AI_MODEL` blank in this phase.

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

The build produces compiled JavaScript for the API and shared package and static files in `apps/web/dist`. Run `npm.cmd run start -w @krikbuzz/api` to start the compiled API. Serve the web assets with a host that routes `/api` to Express.

## Repository structure

- `apps/api/` holds Express, the health integration test, and Prisma configuration.
- `apps/web/` holds the Vite app and health page.
- `packages/shared/` holds the shared health schema, type, and path.
- `docs/` holds the [challenge requirements](docs/REQUIREMENTS.md), [architecture](docs/ARCHITECTURE.md), and [implementation plan](docs/IMPLEMENTATION_PLAN.md).
- `AGENTS.md` records permanent project rules.

## Status and roadmap

Phase 1 covers the workspace foundation, health check, schema configuration, and verification commands. Phase 2 adds the database schema and authentication. Later phases cover the simulator, WebSocket replay, predictions and leaderboard, fan chat, AI, full frontend integration, deployment, bonus features, and the final audit.
