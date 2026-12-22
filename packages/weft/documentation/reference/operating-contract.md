# Weft release and operating contract

Weft is pre-1.0. The candidate-stable deployment is one Bun engine using durable SQLite storage with automatic maintenance. Its contract covers workflow checkpoints, recovery of registered workflows, durable timers, and the activity retry rules below. Candidate-stable describes the deployment people can try today. The 1.0 compatibility promise is still pending.

## Runtime and storage

| Configuration | Availability and qualification |
| --- | --- |
| Bun server with local SQLite | Published Weft 0.30.1 declares Bun 1.3.13 or newer and exposes `@lostgradient/weft/storage/bun-sqlite`. The workspace exports map has no `./storage/bun-sqlite` subpath: the workspace reaches the same adapter through the separate `@lostgradient/storage-bun-sqlite` package (`BunSQLiteStorage`). The [Bun restart fixture](../../src/server/bun-watch-restart.integration.test.ts) verifies recovery over HTTP from the same SQLite file. |
| Node with an injected server host | Experimental source configuration. The workspace exports `nodeServerHost` at `@lostgradient/weft/node`. The [Node integration fixture](../../src/server/node-runtime.integration.test.ts) verifies REST, remote worker activities, SSE, and MCP with `MemoryStorage`. Weft 0.30.1 lacks this entry point. Durable Node server deployments require separate qualification. |
| SQLite-backed Cloudflare Durable Object | Supported under the [single-host contract](#cloudflare-durable-object-contract) since 2026-12-12 (P-COR-190). A real deployment held durability through the output gate across 191 aborts, and its billed rows matched the local meter exactly ([deployment record](https://linear.app/lost-gradient/document/p-cor-190-entry-criterion-2-weft-on-a-real-cloudflare-durable-object-1b2786264a3b)). The [workerd fixture](../../../../testing/weft-cloudflare/src/weft-durable-object.workerd.integration.test.ts) runs one engine per object with `nodejs_compat`, SQLite, default ownership, and alarm-driven manual maintenance. It exercises durable timers, activities, signals, retry backoff, schedules, retention sweeps, `pruneCheckpoints`, and `purge`, with recovery after the object is evicted (`ctx.abort()`) between accepting work and its due time. The host's alarm rule: after it accepts work and after each `runMaintenance()`, it sets one alarm for `engine.nextDueAt()`, or deletes the alarm when that is `undefined`. A run parked on a one-hour timer holds an alarm for that timer and wakes the object no sooner, A signal raced against a one-hour sleep is the same: the sleep is a stored timer whose timeout survives an eviction, which the engine's [`next-due-at` tests](../../src/core/engine/next-due-at.test.ts) prove under manual maintenance rather than the workerd fixture (COR-3138). The [single-host contract](#cloudflare-durable-object-contract) below is what the fixture proves. |
| Browser or request-scoped surfaces | Experimental. IndexedDB, WebExtension storage, and the Service Worker runtime require real-browser qualification in a required CI check before promotion. The request-scoped worker, authoring, and A2A entry points have [workerd coverage](../../src/worker/workerd.integration.test.ts). A request-scoped import alone provides no long-lived engine or server. |
| In-memory or custom storage | Use `MemoryStorage` when restart loss is acceptable. Other adapters require qualification for the intended host, persistence, and ownership mode. An adapter reporting ephemeral persistence cannot support durable recovery. |

### Cloudflare Durable Object contract

The declared contract is a single host: one engine per object, default ownership (`'none'`), and alarm-driven maintenance. It relies on the runtime running one instance of an object at a time, so it needs no fencing mode. The object's own engine stamps no ownership marker. The first engine opened on the object's storage with a fencing mode stamps it in the object's SQLite, and a later one with another fencing mode is rejected with `OwnershipModeMismatchError`; the marker only catches a mixed fencing configuration, and it does not make two instances safe.

The [workerd fixture](../../../../testing/weft-cloudflare/src/weft-durable-object.workerd.integration.test.ts) proves the contract on local workerd (Miniflare) with no Cloudflare deployment:

- **Crash.** The object is reset with `ctx.abort()` at each kill point of a checkpoint commit, and in an activity after its effect. The outcomes match the Bun matrix in [crash recovery](./crash-recovery.md#durable-object-host), which has a Durable Object column and names what differs on this host.
- **Fencing.** A second engine with a fencing mode that conflicts with the first fencing engine's is rejected by the ownership marker, also after the object was reset.
- **Storage.** A truncated, garbage or empty checkpoint row, or an undecodable event row, fails only its run with `PersistedDataCorruptError`, and another run on the object completes. A checkpoint from a newer schema stops recovery and leaves the run untouched. The frozen snapshots of `tests/checkpoint-compat` all decode through the Durable Object adapter.
- **Upgrade.** A parked run does not migrate to a newly registered version. When the object comes back with a compatible redeploy (same workflow version, another revision), the run resumes and the code the object has registered finishes it. When the workflow version changed, the run fails with `VersionMismatchError`. A run pinned by a `workerVersioningPolicy` is the exception. A pin routes the run's remote activities to the build the run is bound to, and an in-process workflow body always runs the code registered now, so the pin cannot select that code. The engine therefore refuses a pinned run whose registered revision is not the revision its bound build declares: `engine.resume(id)`, `engine.retryFailed(id)` and a default `engine.fork(id)` reject with `PinnedWorkflowRevisionDivergedError` before any workflow code runs, for a changed workflow version as well as a compatible redeploy, and a due delayed start stays pending. `recoverAll()` isolates the refusal to that run: it skips it, dispatches a `WorkflowRecoverySkippedEvent` with reason `'pinned-revision-diverged'`, and recovers every other run, so a host that recovers in its constructor still constructs the object. The refusal writes nothing and does not fail the run: it stays `running` and bound to its build until an engine registers the definition at the bound revision. The guarantee is single-host: under `ownership: 'workflow-lease'` a divergent engine can hold the run's claim. The `auto-upgrade` policy is not covered.
- **Durability.** Rows written since the last confirmed commit are lost when the object aborts, so a committed step is durable only once the runtime confirms the write, not when the engine's batch returns. The host must let the output gate, or an awaited `ctx.storage.sync()`, confirm writes before any external effect; without that, a step can run again. The fixtures model this locally, with `ctx.storage.sync()` before each effect and a `confirm: false` fixture that aborts without it. A real deployment on 2026-12-12 confirmed it across 191 aborts ([deployment record](https://linear.app/lost-gradient/document/p-cor-190-entry-criterion-2-weft-on-a-real-cloudflare-durable-object-1b2786264a3b)).

### Multi-engine ownership

Several engines may share one store only in a configuration this table advertises. Each engine runs in its own process with its own storage connection, and every engine uses the same fencing mode. The [multi-engine fencing suite](../../src/testing/multi-engine-fencing-scenarios.test-support.ts) proves each advertised row with real Bun processes contending for the same runs. It runs on Bun SQLite in [Weft's fixture](../../src/testing/multi-engine-fencing.integration.test.ts) and on Postgres in the [`testing/weft-postgres` fixture](../../../../testing/weft-postgres/src/multi-engine-fencing-postgres.integration.test.ts), which keeps the Postgres adapter out of Weft's dependencies. It covers concurrent starts and resumes, concurrent recovery, an owner stopped with `SIGSTOP` mid-step and continued after a takeover, an owner whose storage connection fails until another engine takes over, and a renewal that fails once and recovers before expiry. In each scenario, one process advances each run, and a stale owner's commit is rejected. Clocks and maintenance are driven by the test, never by real time. The [contract test](../../src/testing/multi-engine-fencing-contract.test.ts) fails when this table advertises a row no fixture runs, or omits one a fixture does.

`BunSQLiteStorage` is advertised for processes on one machine sharing one local file, not for a file on a network filesystem. `PostgresStorage` is the multi-host backend: its rows run against a live server in CI. In the fixture, `'workflow-lease'` engines use `backgroundTasks: 'manual'`. `'lease'` engines use automatic background tasks, because `'lease'` rejects manual maintenance; the test renews each lease itself through the lease manager's `renewOnce`. The `'lease'` concurrent-recovery row constructs its engines with `new Engine`, so that the lease is taken inside `recoverAll`. Every other adapter that can report `conditionalBatch` has no multi-engine fixture and is not advertised, `HTTPStorage` (which reports it only with `remoteConditionalBatch: true`) included. The contract test also fails when an exported storage adapter that can report `conditionalBatch` has no row here. A Cloudflare Durable Object keeps its [single-host contract](#cloudflare-durable-object-contract); running several objects over one store is not claimed.

| Storage adapter | Ownership | Multi-engine use | Evidence |
| --- | --- | --- | --- |
| `BunSQLiteStorage` | `'workflow-lease'` | Advertised: processes on one machine, one local file | [Fencing fixture](../../src/testing/multi-engine-fencing.integration.test.ts) |
| `BunSQLiteStorage` | `'lease'` | Advertised: processes on one machine, one local file | [Fencing fixture](../../src/testing/multi-engine-fencing.integration.test.ts) |
| `PostgresStorage` | `'workflow-lease'` | Advertised: hosts sharing one server | [Fencing fixture](../../../../testing/weft-postgres/src/multi-engine-fencing-postgres.integration.test.ts) |
| `PostgresStorage` | `'lease'` | Advertised: hosts sharing one server | [Fencing fixture](../../../../testing/weft-postgres/src/multi-engine-fencing-postgres.integration.test.ts) |
| `NodeSQLiteStorage` | `'workflow-lease'` | Not advertised | None |
| `NodeSQLiteStorage` | `'lease'` | Not advertised | None |
| `NeonStorage` | `'workflow-lease'` | Not advertised | None |
| `NeonStorage` | `'lease'` | Not advertised | None |
| `TursoStorage` | `'workflow-lease'` | Not advertised | None |
| `TursoStorage` | `'lease'` | Not advertised | None |
| `HTTPStorage` | `'workflow-lease'` | Not advertised | None |
| `HTTPStorage` | `'lease'` | Not advertised | None |
| `LMDBStorage` | `'workflow-lease'` | Not advertised | None |
| `LMDBStorage` | `'lease'` | Not advertised | None |
| `D1Storage` | `'workflow-lease'` | Not advertised | None |
| `D1Storage` | `'lease'` | Not advertised | None |
| `CloudflareDurableObjectSQLiteStorage` | `'workflow-lease'` | Not advertised | None |
| `CloudflareDurableObjectSQLiteStorage` | `'lease'` | Not advertised | None |
| `IndexedDBStorage` | `'workflow-lease'` | Not advertised | None |
| `IndexedDBStorage` | `'lease'` | Not advertised | None |
| `MemoryStorage` | `'workflow-lease'` | Not advertised: one process only | None |
| `MemoryStorage` | `'lease'` | Not advertised: one process only | None |

### Runtime matrix

The workspace `package.json` exports map is the list of subpaths: the matrix has one row for each. The [runtime matrix test](../../src/runtime-matrix.integration.test.ts) imports each subpath on Bun, on Node 22 or later, and inside workerd, and compares what it saw with this table. A cell is `loads` when the import completes, or `fails:` followed by text the thrown error contains. It fails when a subpath has no row, a row has no subpath, or a cell differs from the observation. `loads` says the module evaluates there. It does not say its host runs there: `bunServerHost` needs `Bun.serve`, `nodeServerHost` needs a Node listener, and the `./testing` subprocess helpers need `Bun.spawn`, none of which a request-scoped host has.

| Subpath                        | Bun   | Node  | workerd |
| ------------------------------ | ----- | ----- | ------- |
| `.`                            | loads | loads | loads   |
| `./client`                     | loads | loads | loads   |
| `./bun`                        | loads | loads | loads   |
| `./node`                       | loads | loads | loads   |
| `./testing`                    | loads | loads | loads   |
| `./worker`                     | loads | loads | loads   |
| `./worker/authoring`           | loads | loads | loads   |
| `./worker/generated-authoring` | loads | loads | loads   |
| `./a2a`                        | loads | loads | loads   |

### Request-scoped hosts

A request-scoped host, such as a Cloudflare Durable Object, runs code only while a request or an alarm is being handled, and the runtime may discard its memory between wake-ups. Weft qualifies it under these obligations:

- **Entry points.** Import the root `@lostgradient/weft` (the engine and workflow authoring), `./client`, `./worker`, `./worker/authoring`, `./worker/generated-authoring`, and `./a2a`. Do not use `./bun`, `./node` or `./testing`: they load in workerd, but their hosts need a listening server or child processes.
- **Engine configuration.** Create the engine with `backgroundTasks: 'manual'`. That mode starts no interval and rejects `startScheduler: true`, `detectSecondInstance` and `ownership: 'lease'`.
- **Maintenance.** The host drives `engine.runMaintenance()` from its own wake-ups and awaits each call before it schedules the next. Nothing else fires durable timers, scheduled starts, retry backoff or retention. `engine.nextDueAt()` reports when the next call has work to do, and starts no timer.
- **Wake-ups.** The host arms its wake-up from `engine.nextDueAt()`: after each `runMaintenance()`, and after any request that starts, signals, cancels or reschedules work. It sets the alarm for the time `nextDueAt()` resolves to (a time already past means work is due now) and deletes the alarm when it resolves `undefined`. The time covers durable timers (sleeps, including a `ctx.sleep()` branch of `ctx.race()` or `ctx.all()`, retry backoff, execution deadlines, delayed starts, schedule fires, terminal cleanup, finalizer retries) and the retention deadline of the oldest terminal run a policy covers, so no cadence is needed while a run waits. While this engine is still driving a run toward its next durable wait, such as an activity executing, including one racing a signal in `ctx.race()`, it resolves to now: ask again after the next `runMaintenance()`. Update-response expiry, alert evaluation and source refresh run on whichever wake-up comes next and set no due time. A `ctx.sleep()` branch of `ctx.race()` or `ctx.all()`, such as the timeout on `ctx.race([ctx.waitForSignal('approval'), ctx.sleep('1h')])`, stores a `sleep` timer like a top-level `ctx.sleep()` does (`wf-deadline:{fireAt}:sleep:{workflowId}:{operationId}` with its `timer-idx:sleep:{workflowId}:{operationId}` index, where the operation id is the branch's, such as `race:{step}:{index}`) at its checkpointed deadline: `nextDueAt()` reports it, `runMaintenance()` at that time settles the branch, and the timer survives an eviction while the run is parked. A branch that settles any other way, such as the signal winning the race, removes its timer before the race settles. A run parked in such a race before this release has no stored timer, and gets one when it next replays, which recovery does when the host restarts. Under `ownership: 'workflow-lease'`, `nextDueAt()` also includes the earliest renewal deadline among this engine's held claims, including runs parked indefinitely on a signal. The deadline is the last committed claim grant or renewal time plus `workflowClaimRenewInterval`; repeated reads never move it. An early maintenance wake renews using `getNow()` and advances that deadline only after the renewal commits. Released or lost claims contribute no renewal deadline, and an idle engine holding no claims adds no wake-up. Work another host wrote into a shared store is outside this contract.
- **Recovery.** An instance created after an eviction recovers the runs still open in storage, so the host keeps nothing in memory that the engine needs to resume.
- **Durability.** Rows written since the last confirmed commit are lost when the object aborts. The host must let the output gate, or an awaited `ctx.storage.sync()`, confirm writes before any external effect, so an effect never happens before the checkpoint that precedes it is durable. Without that, a step can run again. The Durable Object fixtures model this locally. A real deployment on 2026-12-12 confirmed it: 191 `ctx.abort()` crashes during runs of external effects each repeated at most the effect in flight. A crash of a machine or a location was not tested. [Crash recovery](./crash-recovery.md#durable-object-host) has the fixtures.

Backchannel handles transport at the host boundary. Its own Node and workerd fixtures qualify the handlers exercised there. Engine recovery, ownership, and maintenance depend on the Weft host and storage combination.

## Supported configurations

Find the row for the configuration you run. Its status is what Corvidae says about it, and its gate is the test file that is the evidence. A row is Supported only when its gate file exists, and each row rests on its own gate: a single-host row never cites multi-host evidence, so a single-host release does not wait on multi-host work. [`supported-configurations.ts`](../../src/supported-configurations.ts) holds the same rows, and [its contract test](../../src/supported-configurations-contract.test.ts) fails when this section and the registry disagree.

| Id | Runtime | Storage | Ownership | Maintenance | Status | Gate | Issue |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `bun-sqlite-single-host` | Bun | `BunSQLiteStorage` | `'none'` | automatic | Supported | [checkpoint kill points](../../src/testing/checkpoint-kill-points.integration.test.ts), [upgrade fixture](../../tests/upgrade-fixture/upgrade-fixture.test.ts) | COR-3052, COR-3054 |
| `cloudflare-durable-object` | Cloudflare Durable Object (workerd) | `CloudflareDurableObjectSQLiteStorage` | `'none'` | manual, alarm-driven | Supported | [workerd suite](../../../../testing/weft-cloudflare/src/weft-durable-object.workerd.integration.test.ts) | COR-3062, COR-3121, COR-3138 |
| `node-injected-host` | Node with an injected server host | `MemoryStorage` | `'none'` | automatic | Experimental | [Node fixture](../../src/server/node-runtime.integration.test.ts) | None |
| `request-scoped-worker` | Request-scoped worker (workerd) | None (no storage adapter) | `'none'` | host-driven | Experimental | [workerd worker suite](../../src/worker/workerd.integration.test.ts) | COR-2750 |
| `indexeddb-browser` | Browser, WebExtension or Service Worker | `IndexedDBStorage` | `'none'` | host-driven | Experimental | None | None |
| `memory-storage` | Any | `MemoryStorage` | `'none'` | automatic | Not claimed | None | None |
| `unlisted` | Any other | Any other | any | any | Not claimed | None | None |

`indexeddb-browser` keeps the Experimental status the [runtime and storage table](#runtime-and-storage) gives it and has no gate: IndexedDB, WebExtension storage and the Service Worker runtime still require real-browser qualification in a required CI check before promotion, and no test file here runs them.

The multi-engine rows (several engines on one store, ownership `'workflow-lease'` or `'lease'`) are not repeated here. The [multi-engine ownership table](#multi-engine-ownership) is their one source, and the registry's rows for them are checked against that table and against the fencing fixtures' own registry. Multi-host support is advertised only where those fixtures pass, which is `BunSQLiteStorage` and `PostgresStorage`; every other adapter and mode is Not claimed.

A supported upgrade keeps the persisted schema versions; [Which upgrades keep your runs](#which-upgrades-keep-your-runs) says what that means and what to do otherwise.

### What the gates prove, and how to rerun them

`weft conformance` proves the RemoteWorker protocol: that a worker command speaks the protocol correctly against a sandboxed in-memory engine ([`run-conformance.ts`](../../src/conformance/run-conformance.ts)). It checks no storage adapter and no ownership mode. The gates in the table are the evidence for those, and each Supported row's gate reruns from the repository root with:

- `bun-sqlite-single-host`: `bun test packages/weft/src/testing/checkpoint-kill-points.integration.test.ts packages/weft/tests/upgrade-fixture/upgrade-fixture.test.ts`
- `cloudflare-durable-object`: `bun test testing/weft-cloudflare/src/weft-durable-object.workerd.integration.test.ts`
- `BunSQLiteStorage-workflow-lease`: `bun test packages/weft/src/testing/multi-engine-fencing.integration.test.ts`
- `BunSQLiteStorage-lease`: `bun test packages/weft/src/testing/multi-engine-fencing.integration.test.ts`
- `PostgresStorage-workflow-lease`: `bun test testing/weft-postgres/src/multi-engine-fencing-postgres.integration.test.ts`
- `PostgresStorage-lease`: `bun test testing/weft-postgres/src/multi-engine-fencing-postgres.integration.test.ts`

The Postgres fixture skips its tests when no Postgres server is reachable (see its file header), so a skipped run is no evidence for the two `PostgresStorage` rows.

`weft doctor` reports which row a store falls under: the ownership mode the store records (or that it records none), whether its storage reports `conditionalBatch`, and the matching row with its status and gate command. `weft doctor` opens Bun SQLite only, so it reports on that store. With `--json` the same fields are `ownership` and `support`. A recorded mode that the registry does not advertise for the adapter, or a marker that does not decode, is reported as Not claimed.

## Activity retries

A retry policy controls eligible failed attempts and their backoff. Durable backoff timers need a running scheduler or host-driven maintenance. Weft may dispatch again if the external system completed an attempt and the engine stopped before recording the result. An eligible reconciliation verifier may establish that the effect already completed. Otherwise, use an idempotency key that stays stable across attempts, or fence writes in the receiving system with Weft's workflow execution and activity attempt tokens. External effects have no exactly-once guarantee.

The [durable activity retry fixture](../../src/core/engine/memo-durable-activity-retry-timer.test.ts) drives a real retry through manual maintenance. The [memo activity recovery fixture](../../src/core/engine/memo-durable-activity.test.ts) exercises both reuse of a committed activity result and redispatch of an unkeyed activity after a crash before the memo commits.

## Ownership and maintenance

| Engine ownership | Configuration |
| --- | --- |
| `'none'` (default) | Run one engine per durable store or isolated storage scope. The host can use automatic scheduling or drive maintenance explicitly. |
| `'lease'` | One active owner for the whole store. Use automatic maintenance and a backend with authoritative, atomic `conditionalBatch` across contenders. |
| `'workflow-lease'` | One owner per workflow. Engines sharing a store need the same ownership mode and a backend with authoritative, atomic `conditionalBatch` across contenders. With manual maintenance, tick often enough to renew claims before expiry. Takeover also requires a live engine running recovery or maintenance. |

Use `backgroundTasks: 'manual'` when the host cannot keep engine-lifetime timers running. The host must call and await `engine.runMaintenance()` at the time reported by `nextDueAt()` to drive due timers, scheduled starts, claim renewal, and other maintenance. Claim renewal uses the configured `getNow()` clock; an explicit `runMaintenance(now)` argument controls the durable-timer tick only. `await engine.nextDueAt()` resolves to the epoch-millisecond time of the next maintenance work, or `undefined` when there is none, so a host sleeps until then instead of polling. The Cloudflare fixture sets its next alarm from it after it accepts work and after each maintenance run, as the Cloudflare row above states.

Unsupported configurations include multiple engines accessing the same storage scope in `'none'`, mixed or unfenced writers on a leased store, lease modes on a backend without cross-contender atomic conditional writes, `'lease'` with manual maintenance, and `'workflow-lease'` with `detectSecondInstance: true`. The ownership marker rejects conflicting fenced modes. An unfenced writer ignores that marker, so deployment infrastructure must enforce the topology.

See the [shared-store guide](../guides/shared-store-ownership.md) for deployment, renewal, and rollback. The [ownership tests](../../src/core/engine/ownership-options.test.ts), [mode-marker tests](../../src/core/engine/ownership-mode-marker.test.ts), and [two-engine scenarios](../../src/core/engine/workflow-claim-deployment-scenarios.test.ts) exercise option rejection, fencing, and takeover inside one process. The [multi-engine fencing suite](../../src/testing/multi-engine-fencing-scenarios.test-support.ts) exercises fencing and takeover between processes, for the configurations [multi-engine ownership](#multi-engine-ownership) advertises.

## Upgrades, retention and maintenance

### Which upgrades keep your runs

Weft stamps two schema versions: the persisted-data version (`weft:schema-version`, written by `Engine.create`) and the checkpoint version (`schemaVersion` on every checkpoint). Both are `2` today ([provenance and stamp test](../../tests/upgrade-fixture/upgrade-fixture.test.ts)). It opens a store only at exactly those versions and never reshapes one in place: a refused store keeps its stamp and records byte for byte ([refusal test](../../src/core/persisted-data-incompatible-error.test.ts)).

- **A supported upgrade is a release that keeps both versions.** The [upgrade fixture](../../tests/upgrade-fixture/upgrade-fixture.test.ts) opens a copy of a store written by the published release named in its [provenance](../../tests/upgrade-fixture/provenance.json), with the current code. Every run reads back as the older release recorded it, the run parked on a timer and the run parked on a signal recover and finish, and `verifyEventLog` passes for every run. [`generate.ts`](../../tests/upgrade-fixture/generate.ts) rebuilds the store from npm.
- **Any release that changes either version needs a drain.** Let in-flight runs finish on the Weft that wrote them, or restore a backup, before you start the new release. Until then Weft refuses the store: `Engine.create` throws `PersistedDataIncompatibleError`, naming whether the store is older or newer than this Weft ([direction test](../../src/core/persisted-data-incompatible-error.test.ts)), and `recoverAll()` rejects a newer checkpoint with `CheckpointSchemaVersionError` and leaves the run untouched ([repair procedure](./crash-recovery.md#a-newer-checkpoint-schema)). No migration code ships.
- **`weft doctor` shows where a store stands.** It prints the store stamp, the versions this Weft supports, and the number of live checkpoints and of checkpoint history entries per schema version, and it reports a critical recommendation for every mismatch. Run it against a copy of the store before an upgrade ([doctor tests](../../src/diagnostics/doctor.test.ts)).

### Retention and checkpoint history

- **Retention applies to terminal runs only.** The sweep removes a completed, failed, cancelled or timed-out run once its window has passed, and never a pending, running or parked one, however old ([on-disk test](../../src/core/engine/retention-on-disk.test.ts)).
- **A workflow's own retention replaces the engine default for that type.** The engine's `retention` applies to every type that sets none ([on-disk test](../../src/core/engine/retention-on-disk.test.ts), [in-memory test](../../src/core/__tests__/workflow-retention.test.ts)).
- **Checkpoint history keeps the last `checkpointHistory` checkpoints per run (default 10).** The prune runs after each commit, so one a process missed is taken by the next commit: the run ends with exactly the configured number ([on-disk test](../../src/core/engine/retention-on-disk.test.ts), [prune unit test](../../src/core/engine/checkpoint-history-prune.test.ts)). `pruneCheckpoints` and `purge` are explicit calls that remove history or runs when you make them ([prune tests](../../src/core/checkpoint-prune.test.ts), [purge tests](../../src/core/engine/bulk-operations-purge.test.ts)).
- **Purging a run removes only that run.** After `runMaintenance()` the expired run is gone and every retained run is still readable ([upgrade fixture](../../tests/upgrade-fixture/upgrade-fixture.test.ts)).

### Who runs maintenance

- **In `backgroundTasks: 'automatic'` mode the engine does.** It sweeps retention on an interval, every five minutes by default (`retentionSweepInterval`), removing at most `retentionSweepBatchSize` runs (default 1000) per sweep, and only when some retention policy is configured ([defaults, interval and batch size](../../src/core/__tests__/workflow-retention.test.ts), [default values](../../src/core/types.test.ts)).
- **In `'manual'` mode the host does.** The engine arms no sweep interval, so `runMaintenance()` is the only thing that sweeps, along with firing due timers; call it as often as the retention precision you need and the timers you accept require ([on-disk test](../../src/core/engine/retention-on-disk.test.ts)).
