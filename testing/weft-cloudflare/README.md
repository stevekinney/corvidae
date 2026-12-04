# Weft Cloudflare integration tests

This private workspace verifies Weft in a SQLite-backed Cloudflare Durable Object. The workerd suite exercises alarm-driven wakeups, activity execution, concurrent timers, and recovery after object eviction.

Run `bun run --filter @lostgradient/weft-cloudflare-testing test` for the open-run helper tests. The hosted `bun run --filter @lostgradient/weft-cloudflare-testing test:slow` lane runs the Durable Object integration tests.
