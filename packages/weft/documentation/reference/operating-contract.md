# Weft release and operating contract

Weft is pre-1.0. The candidate-stable deployment is one Bun engine using durable SQLite storage with automatic maintenance. Its contract covers workflow checkpoints, recovery of registered workflows, durable timers, and the activity retry rules below. Candidate-stable describes the deployment people can try today. The 1.0 compatibility promise is still pending.

## Runtime and storage

| Configuration | Availability and qualification |
| --- | --- |
| Bun server with local SQLite | Published Weft 0.30.1 declares Bun 1.3.13 or newer and exposes `@lostgradient/weft/storage/bun-sqlite`. The workspace exports map has no `./storage/bun-sqlite` subpath: the workspace reaches the same adapter through the separate `@lostgradient/storage-bun-sqlite` package (`BunSQLiteStorage`). The [Bun restart fixture](../../src/server/bun-watch-restart.integration.test.ts) verifies recovery over HTTP from the same SQLite file. |
| Node with an injected server host | Experimental source configuration. The workspace exports `nodeServerHost` at `@lostgradient/weft/node`. The [Node integration fixture](../../src/server/node-runtime.integration.test.ts) verifies REST, remote worker activities, SSE, and MCP with `MemoryStorage`. Weft 0.30.1 lacks this entry point. Durable Node server deployments require separate qualification. |
| SQLite-backed Cloudflare Durable Object | Experimental. The [workerd fixture](../../../../testing/weft-cloudflare/src/weft-durable-object.workerd.integration.test.ts) runs one engine per object with `nodejs_compat`, SQLite, default ownership, and alarm-driven manual maintenance. It exercises durable timers, activities, signals, retry backoff, schedules, retention sweeps, `pruneCheckpoints`, and `purge`, with recovery after the object is evicted (`ctx.abort()`) between accepting work and its due time. The host's alarm rule: after it accepts work and after each `runMaintenance()`, it sets one alarm for `engine.nextDueAt()`, or deletes the alarm when that is `undefined`. A run parked on a one-hour timer holds an alarm for that timer and wakes the object no sooner. The [single-host contract](#cloudflare-durable-object-contract) below is what the fixture proves. |
| Browser or request-scoped surfaces | Experimental. IndexedDB, WebExtension storage, and the Service Worker runtime require real-browser qualification in a required CI check before promotion. The request-scoped worker, authoring, and A2A entry points have [workerd coverage](../../src/worker/workerd.integration.test.ts). A request-scoped import alone provides no long-lived engine or server. |
| In-memory or custom storage | Use `MemoryStorage` when restart loss is acceptable. Other adapters require qualification for the intended host, persistence, and ownership mode. An adapter reporting ephemeral persistence cannot support durable recovery. |

### Cloudflare Durable Object contract

The declared contract is a single host: one engine per object, default ownership (`'none'`), and alarm-driven maintenance. It relies on the runtime running one instance of an object at a time, so it needs no fencing mode. The object's own engine stamps no ownership marker. The first engine opened on the object's storage with a fencing mode stamps it in the object's SQLite, and a later one with another fencing mode is rejected with `OwnershipModeMismatchError`; the marker only catches a mixed fencing configuration, and it does not make two instances safe.

The [workerd fixture](../../../../testing/weft-cloudflare/src/weft-durable-object.workerd.integration.test.ts) proves the contract on local workerd (Miniflare) with no Cloudflare deployment:

- **Crash.** The object is reset with `ctx.abort()` at each kill point of a checkpoint commit, and in an activity after its effect. The outcomes match the Bun matrix in [crash recovery](./crash-recovery.md#durable-object-host), which has a Durable Object column and names what differs on this host.
- **Fencing.** A second engine with a fencing mode that conflicts with the first fencing engine's is rejected by the ownership marker, also after the object was reset.
- **Storage.** A truncated, garbage or empty checkpoint row, or an undecodable event row, fails only its run with `PersistedDataCorruptError`, and another run on the object completes. A checkpoint from a newer schema stops recovery and leaves the run untouched. The frozen snapshots of `tests/checkpoint-compat` all decode through the Durable Object adapter.
- **Upgrade.** A parked run does not migrate to a newly registered version. When the object comes back with a compatible redeploy (same workflow version, another revision), the run resumes and the code the object has registered finishes it. When the workflow version changed, the run fails with `VersionMismatchError`. A pin controls which remote worker build runs work routed to it. An in-process workflow body always runs the code registered now, and the pin does not select it, though the pin still routes the run's remote activities to the pinned build. A pinned run parked under one build is therefore finished by the code the object has registered, and its binding still names the old build. The `auto-upgrade` policy is not covered.
- **Durability.** Rows written since the last confirmed commit are lost when the object aborts, so a committed step is durable only once the runtime confirms the write, not when the engine's batch returns. The host must let the output gate, or an awaited `ctx.storage.sync()`, confirm writes before any external effect; without that, a step can run again. The fixtures model this locally, with `ctx.storage.sync()` before each effect and a `confirm: false` fixture that aborts without it. It is not verified on a deployment.

Coordinated multi-host support, such as `'workflow-lease'` across objects, is not claimed and waits on COR-3053.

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
- **Wake-ups.** The host arms its wake-up from `engine.nextDueAt()`: after each `runMaintenance()`, and after any request that starts, signals, cancels or reschedules work. It sets the alarm for the time `nextDueAt()` resolves to (a time already past means work is due now) and deletes the alarm when it resolves `undefined`. The time covers durable timers (sleeps, retry backoff, execution deadlines, delayed starts, schedule fires, terminal cleanup, finalizer retries) and the retention deadline of the oldest terminal run a policy covers, so no cadence is needed while a run waits. While this engine is still driving a run toward its next durable wait, such as an activity executing, it resolves to now: ask again after the next `runMaintenance()`. Update-response expiry, alert evaluation and source refresh run on whichever wake-up comes next and set no due time. Under `ownership: 'workflow-lease'` the host must also wake within `workflowClaimRenewInterval` to renew claims. Work another host wrote into a shared store is outside this contract.
- **Recovery.** An instance created after an eviction recovers the runs still open in storage, so the host keeps nothing in memory that the engine needs to resume.
- **Durability.** Rows written since the last confirmed commit are lost when the object aborts. The host must let the output gate, or an awaited `ctx.storage.sync()`, confirm writes before any external effect, so an effect never happens before the checkpoint that precedes it is durable. Without that, a step can run again. The Durable Object fixtures model this locally; it is not verified on a deployment. [Crash recovery](./crash-recovery.md#durable-object-host) has the fixtures.

Backchannel handles transport at the host boundary. Its own Node and workerd fixtures qualify the handlers exercised there. Engine recovery, ownership, and maintenance depend on the Weft host and storage combination.

## Activity retries

A retry policy controls eligible failed attempts and their backoff. Durable backoff timers need a running scheduler or host-driven maintenance. Weft may dispatch again if the external system completed an attempt and the engine stopped before recording the result. An eligible reconciliation verifier may establish that the effect already completed. Otherwise, use an idempotency key that stays stable across attempts, or fence writes in the receiving system with Weft's workflow execution and activity attempt tokens. External effects have no exactly-once guarantee.

The [durable activity retry fixture](../../src/core/engine/memo-durable-activity-retry-timer.test.ts) drives a real retry through manual maintenance. The [memo activity recovery fixture](../../src/core/engine/memo-durable-activity.test.ts) exercises both reuse of a committed activity result and redispatch of an unkeyed activity after a crash before the memo commits.

## Ownership and maintenance

| Engine ownership | Configuration |
| --- | --- |
| `'none'` (default) | Run one engine per durable store or isolated storage scope. The host can use automatic scheduling or drive maintenance explicitly. |
| `'lease'` | One active owner for the whole store. Use automatic maintenance and a backend with authoritative, atomic `conditionalBatch` across contenders. |
| `'workflow-lease'` | One owner per workflow. Engines sharing a store need the same ownership mode and a backend with authoritative, atomic `conditionalBatch` across contenders. With manual maintenance, tick often enough to renew claims before expiry. Takeover also requires a live engine running recovery or maintenance. |

Use `backgroundTasks: 'manual'` when the host cannot keep engine-lifetime timers running. The host must call and await `engine.runMaintenance()` on a recurring wake-up to drive due timers, scheduled starts, and other maintenance. `await engine.nextDueAt()` resolves to the epoch-millisecond time of the next maintenance work, or `undefined` when there is none, so a host sleeps until then instead of polling. The Cloudflare fixture sets its next alarm from it after it accepts work and after each maintenance run, as the Cloudflare row above states.

Unsupported configurations include multiple engines accessing the same storage scope in `'none'`, mixed or unfenced writers on a leased store, lease modes on a backend without cross-contender atomic conditional writes, `'lease'` with manual maintenance, and `'workflow-lease'` with `detectSecondInstance: true`. The ownership marker rejects conflicting fenced modes. An unfenced writer ignores that marker, so deployment infrastructure must enforce the topology.

See the [shared-store guide](../guides/shared-store-ownership.md) for deployment, renewal, and rollback. The [ownership tests](../../src/core/engine/ownership-options.test.ts), [mode-marker tests](../../src/core/engine/ownership-mode-marker.test.ts), and [two-engine scenarios](../../src/core/engine/workflow-claim-deployment-scenarios.test.ts) exercise option rejection, fencing, and takeover.
