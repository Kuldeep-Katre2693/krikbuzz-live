# Implementation plan

Submission deadline is December 27, 2026. Phase 1 is the scope of this foundation.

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
| 8. Frontend integration | Connect the match centre to REST and WebSockets. | A user can open the demo, see live scores, reconnect, sign in, submit predictions and chat, view standings, and ask a match question. |
| 9. Deployment and load testing | Deploy the web app and API and exercise the demo under concurrent traffic. | Production health, database connectivity, and secure WebSocket reconnect work. Record load results and correct any observed loss or ordering errors. |
| 10. Bonus features | Implement PWA and push features if schedule permits. | Verify installation and permission-aware notification behavior on supported devices when delivered. |
| 11. Final audit | Check the original challenge, run verification, and prepare submission. | Verify exact API contracts and mandatory requirements, run the automated suite and build, and document deployment and demo instructions. |
