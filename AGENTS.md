# Krikbuzz Live repository instructions

1. Treat PostgreSQL as the authoritative source of truth.
2. Always use `demo` as the public demo match ID.
3. Give every delivery a persistent, increasing integer `seq`.
4. Never reset ball sequence numbers after a restart or a demo match cycle.
5. Reconnect WebSocket clients using their last `seq`. Deliver missed balls in order before live balls.
6. Keep AI out of the live ball pipeline's critical path.
7. Never let AI invent cricket statistics.
8. Enforce authentication, authorization, prediction locking, rate limiting, and moderation server-side.
9. Never allow public signup to choose the admin role.
10. Follow the challenge API contracts in `docs/REQUIREMENTS.md` exactly.
11. Never expose secrets to frontend code.
12. Never commit real `.env` files or API keys.
13. Add automated tests for every important backend feature.
14. Claim tests passed only after executing them successfully.
15. Keep the implementation simple enough to finish by December 27, 2026. Avoid unnecessary abstractions.
