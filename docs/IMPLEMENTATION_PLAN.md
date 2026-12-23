# Implementation plan

Submission deadline is December 27, 2026.

| Phase | Work | Acceptance criteria |
| --- | --- | --- |
| 0. Environment setup | Prepare Node, npm, Git, PowerShell, and access to Neon. | Node and npm meet workspace requirements. The repository opens in the Windows development environment and a developer can obtain a Neon connection string. |
| 1. Project foundation | Scaffold the workspaces, health API, health page, tests, Prisma config, and docs. | Install, typecheck, test, build, lint, and schema validation work from the root. The API returns the exact health response and the web page handles loading, success, and failure. |
| 2. Database schema and authentication | Add required Prisma models and migrations, signup/login, bcrypt password hashing, and JWT bearer authentication. | Migrations apply to Neon. Tests confirm auth response contracts, rejection of invalid credentials and tokens, and server-controlled roles. |
| 3. Cricket engine and simulator | Add scoring, persistent ball events, match listing, ball history, and admin simulation. | Tests cover scoring and innings transitions. The `demo` ID stays fixed and persisted sequence numbers increase across restarts and cycles. Non-admin simulation requests are rejected. |
| 4. WebSocket hub and reconnect replay | Add the `ws` hub and synchronize persisted replay with live fanout. | A client reconnecting with `since` receives all missed deliveries before live balls, in order, including balls committed during replay. |
| 5. Predictions and leaderboard | Add prediction submission, locking, settlement, and ranking. | Tests cover valid buckets, entries after lock, concurrent locking, repeat settlement, and correct standings. |
| 6. Fan chat and moderation | Add chat submission and server-side moderation and rate limiting. | Tests cover accepted and rejected posts, moderation decisions, and throttled users. |
| 7. AI commentary and Ask the Match | Add asynchronous Groq commentary and match-grounded Q&A. | Tests verify ball delivery continues when the provider is slow or unavailable. Answers use persisted facts and match the response contract. |
| 8. Responsive match centre | Build the scoreboard, bounded delivery feed, scorecard, predictions, standings, fan chat, Ask and innings highlights. | Implemented with one WebSocket, reconnect reconciliation, responsive navigation and fan authentication. The [README](../README.md#match-centre) documents browser tests, screenshots and API additions. |
| 9A. Zero-budget deployment readiness | Serve the compiled app and API on one process and prepare a Free Render Blueprint and Neon migration guide. | Run production startup, browser tests, database verification and the load benchmark locally. |
| 9B. Public deployment | Set up the Free service and verify its URL. | Verify HTTPS, WSS, Neon connectivity, cold-start behavior and fan workflows on the public service. |
| 10. Bonus features | Scale WebSockets with Redis and generate AI innings summaries. | Verify broadcast across two instances and three grounded highlights at innings end. |
| 11. Final audit | Check the original challenge, run verification, and prepare submission. | Verify exact API contracts and mandatory requirements, run the automated suite and build, and document deployment and demo instructions. |

Phase 8 verification passed 170 backend tests on isolated PostgreSQL, seven mocked browser tests, and one end-to-end Edge test against Express and PostgreSQL. The browser check covered 320–1440 px layouts. The 50-client WebSocket benchmark received all 1,000 expected deliveries and all 30 replayed deliveries, with no duplicates or ordering errors.

Phase 9A passed 177 backend tests, seven mocked browser tests, one browser integration test, and one compiled production smoke test. The clean lockfile build and pruned runtime passed locally. The [deployment guide](DEPLOYMENT.md) records the compiled 50-client benchmark and the manual rollout steps.
