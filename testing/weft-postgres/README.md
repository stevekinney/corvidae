# Weft Postgres integration tests

This private workspace runs Weft's multi-engine fencing suite on `PostgresStorage` (COR-3053). Each scenario runs real Bun processes, each with its own engine and its own Postgres connection, contending for the same runs in one table. The suite and its child process live in Weft (`packages/weft/src/testing/multi-engine-fencing-scenarios.test-support.ts`); this workspace supplies only the Postgres connection, so Weft names no adapter it does not use at runtime.

The hosted `bun run --filter @lostgradient/weft-postgres-testing test:slow` lane runs the suite. It needs a server: `WEFT_TEST_POSTGRES_URL`, or `initdb` and `pg_ctl` on `PATH` for a disposable cluster. Without either, the tests are registered as skipped.
