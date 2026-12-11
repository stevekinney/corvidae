# Weft Cloudflare integration tests

This private workspace verifies Weft in a SQLite-backed Cloudflare Durable Object. The workerd suite exercises alarm-driven wakeups, activity execution, signals, retry backoff, schedules, delayed starts, retention sweeps, checkpoint pruning and purge, concurrent timers, and recovery after object eviction.

Run `bun run --filter @lostgradient/weft-cloudflare-testing test` for the open-run helper tests. The hosted `bun run --filter @lostgradient/weft-cloudflare-testing test:slow` lane runs the Durable Object integration tests.

## Storage cost bench

`bun run bench`, run from this directory, starts a local workerd and runs each workload in its own Durable Object. It prints the statements, rows read, rows written, explicit transactions and bytes bound that Weft's storage work took, from workerd's own SQL cursor accounting, for a sleep, sequential activities, a signal wait, idle maintenance, and a retention sweep, plus a burst of concurrent starts. It asserts no performance bound, and no test lane runs it. The Worker entry must lie under the working directory, so run it from here.
