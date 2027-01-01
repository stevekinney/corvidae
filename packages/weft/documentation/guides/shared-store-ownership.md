# Sharing a durable store across engines

Two engines can read the same checkpoint and both decide to resume it. Rejecting the second checkpoint write is too late if both engines have already called an external service. Weft's per-workflow ownership mode claims the workflow before running its generator and fences later writes against that claim.

Choose an ownership mode explicitly when more than one process can reach a durable store. Storage durability and execution ownership answer different questions: keeping a checkpoint does not decide who may advance it.

## Choosing a mode

| `ownership` | Execution model | Use it when |
| --- | --- | --- |
| `'none'` | No cross-engine ownership coordination; the default | Exactly one engine uses the store |
| `'lease'` | One store-wide owner; other engines wait for that lease | You need a single active engine with takeover |
| `'workflow-lease'` | One owner per workflow; different engines can advance different workflows | Multiple engines intentionally share a store |

Both lease modes require a storage adapter with `conditionalBatch`: an atomic operation that checks expected bytes and applies writes only if those expectations still hold. The storage backend must make those checks authoritative across the participating processes. An in-memory adapter is useful for tests but does not share state across processes.

For a shared database, each process creates its own connection to the same store and uses the same ownership mode. This minimal local example uses [Bun](https://bun.sh/)'s SQLite adapter; choose storage appropriate to your deployment topology before distributing engines across hosts.

The Bun and Node SQLite adapters wait up to five seconds for another process's write lock. A `conditionalBatch` that loses its race inside that bound returns `false` rather than throwing; a lock held for longer still surfaces SQLite's own `database is locked` error.

```typescript
import { Engine, workflow } from '@lostgradient/weft';
import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';

const greeting = workflow({ name: 'greeting' }).execute(async function* (_context, name: string) {
  return `Hello, ${name}!`;
});

await using storage = new BunSQLiteStorage('./shared-workflows.db');
await using engine = await Engine.create({
  storage,
  workflows: { greeting },
  ownership: 'workflow-lease',
});

const handle = await engine.start('greeting', 'Steve');
console.log(await handle.result());
```

`Engine.create()` checks the storage capability and persisted ownership mode before recovery or scheduling begins. A missing capability fails construction. A conflicting mode raises `OwnershipModeMismatchError`; it does not silently fall back to uncoordinated execution.

## Claims, renewal, and takeover

A **claim** is the durable ownership record for a workflow. Its fencing identity distinguishes the current owner from a previous process that resumes after a pause or network interruption. Starts, recovery, and later engine-owned advancement confirm ownership before executing work. A stale owner cannot commit a checkpoint under its old claim. The [multi-engine fencing suite](../../src/testing/multi-engine-fencing-scenarios.test-support.ts) shows this between real processes, on Bun SQLite in [Weft's fixture](../../src/testing/multi-engine-fencing.integration.test.ts) and on Postgres in the [`testing/weft-postgres` fixture](../../../../testing/weft-postgres/src/multi-engine-fencing-postgres.integration.test.ts). An owner is stopped with `SIGSTOP`, or its storage connection is cut, while a step is in flight. Another process takes the run over and finishes it. When the old owner comes back, its commit is rejected and it dispatches nothing more for that run. The [operating contract](../reference/operating-contract.md#multi-engine-ownership) lists the storage adapters and modes this is advertised for.

The current owner renews its claims. If it crashes, another engine can acquire an expired claim and resume from durable state. Takeover still depends on a participating engine running recovery or maintenance; expiry does not start a replacement process for you.

What reaches a workflow through another engine waits in the store for its owner. In the pass that renews its claims, an owner also looks for signals, coordinated updates, and the answers remote workers gave another engine's server, and resumes the workflows they belong to.

| Option | Default | Constraint |
| --- | --- | --- |
| `workflowClaimTtl` | 30 seconds | Positive and at least three times the renewal interval |
| `workflowClaimRenewInterval` | 5 seconds | Positive and strictly below the claim lifetime |
| `leaseTtl` | 30 seconds | Store-wide lease mode only; positive |
| `leaseRenewInterval` | 5 seconds | Store-wide lease mode only; strictly below the lease lifetime |
| `leaseWaitTimeout` | 60 seconds | Positive boot-time wait for the store-wide lease |

Keep the default timing unless measurements of your storage latency and scheduling pauses justify a different configuration. A longer claim lifetime also makes crash takeover slower. Per-workflow ownership cannot be combined with `detectSecondInstance: true`, because that detector assumes one global owner.

### Cross-process claim visibility

`await engine.claimHolder(workflowId)` is a durable-storage read, available on any engine sharing the store—including one that has never itself held the claim. It reads the exact same holder record and the exact same expiry judgment (`isWorkflowClaimExpired`, the grace-adjusted deadline) that `takeover()` uses to decide whether it would be fenced right now. That is the guarantee: `claimHolder`'s answer and a concurrent `takeover` attempt's fencing decision are computed from the same durable state with the same rule, so the two cannot disagree about what "held" means.

It resolves to one of three shapes:

- `undefined`—no engine has ever claimed this workflow, or what is stored of its claim can't be read.
- `{ heldByAnyProcess: false, heldByThisProcess: false, epoch }`—no engine has the workflow. Its claim is past the grace-adjusted expiry deadline, so it is eligible for takeover, or it was released, as `release` and terminal completion do. The epoch of a released claim stays. Reading this does not itself trigger a takeover.
- `{ heldByAnyProcess: true, heldByThisProcess, epoch }`—a live claim. `heldByThisProcess` is `true` only when the record's `engineId` matches this process's own; it is never `true` on an expired record.

**What a `true` licenses, and what it does not.** This is a storage read, not a lock: another process holding the claim can renew, release, or lose it the instant after `claimHolder` resolves. A `heldByAnyProcess: true` observed a moment ago is exactly that—evidence current as of that read, useful for a maintenance pass deciding whether to leave a workflow's state alone rather than prune it out from under a live owner. It is not a guarantee that holds for any longer than the instant it was read, and it does not grant permission to skip the actual fenced write path (`acquire`/`renew`/`release`/`takeover`) for any action that itself needs fencing.

**What a `false` (or `undefined`) does not license.** The absence of a live claim at read time is not a green light for an unfenced write. Another process can acquire the very claim you just observed as absent between your read and your subsequent write—that race is exactly what `acquire`/`takeover`'s `conditionalBatch` CAS exists to close, and `claimHolder` performs no CAS of its own. Treat a `false`/`undefined` result as "safe to _investigate_ pruning this workflow's state," not "safe to prune it without going through the fenced write path that would actually contend for it."

### Cancel only what you decided on

`engine.cancel(workflowId)` ends a workflow whichever engine runs it, including one that took it up after you looked. To leave a run alone that another engine took up, or launched, after you looked, pass what you read:

```typescript
const state = await engine.get(workflowId);
const claim = await engine.claimHolder(workflowId);
if (state !== null && claim?.heldByAnyProcess !== true) {
  const outcome = await engine.cancel(workflowId, {
    expected: { status: state.status, claimEpoch: claim?.epoch ?? null },
  });
  if (outcome.status === 'changed') {
    // Another engine has the workflow, or it moved on. Nothing was written: look again.
  }
  // An owner whose claim had expired and that renewed it since is not told apart: its run ended.
}
```

The status and the claim are conditions of the batch that ends the workflow. After `changed`, nothing was written and the workflow goes on, in this engine as in any other, whichever ownership mode they use. An engine that takes a workflow raises its `epoch`. An engine that prepared a workflow launches it under the same epoch, which is why the status counts as well. The epoch stays when a claim is released, so an engine that took the workflow after you looked and let go of it again is noticed too. A `claimEpoch` of `null` requires that no engine has ever claimed the workflow. It also answers `changed` when what is stored of the claim can't be read, and then nothing is canceled. A workflow that has ended answers `already-terminal`, and one that does not exist throws, as they do without the condition.

**A renewal is not detected.** It keeps the epoch. If you read an expired claim and its owner was only slow, the owner can renew it before your cancel, and the cancel then ends a run that its owner has just resumed. An expired claim says that an owner is late, not that it is gone. Where that matters, let an engine take the workflow over, which raises the epoch, before you decide to end it.

### Host-driven maintenance

With `backgroundTasks: 'manual'`, the host owns the maintenance cadence. Per-workflow ownership supports this mode: call and await `engine.runMaintenance()` regularly enough to renew claims before they expire. Concurrent calls are supported, but awaiting each cycle before scheduling the next keeps the host's cadence easier to reason about. A virtual clock in a test must advance along with explicit maintenance calls.

`backgroundTasks: 'manual'` starts no engine-lifetime timers or intervals. Work that is awaited inside a host call can still hold a call-scoped timer for exactly as long as that call runs: an activity's per-attempt timeout does, and so does a workflow finalizer that declares no `timeout`, which renews its `running` teardown marker on a short interval while the finalizer executes so a peer does not mistake a slow finalizer for a crashed host. The timer is cleared when the finalizer settles or the engine is disposed, and a host that is suspended mid-call stops renewing along with the finalizer itself.

The store-wide `'lease'` mode does not support manual background tasks. Configure the supported posture rather than assuming a manual host tick renews a global lease.

### The clock seam

`Engine.create({ getNow })` injects the wall-clock source every ownership-mode decision reads: claim issue, renewal, and expiry (`isWorkflowClaimExpired`'s grace-adjusted deadline) all resolve `now` from this one function, defaulting to `Date.now` when omitted. `runMaintenance(now = engine's own getNow())` renews claims through `workflowClaimRenewalTask.runOnce()` before it ticks the durable-timer scheduler, so a single `getNow` and a single `runMaintenance` call are what a `backgroundTasks: 'manual'` host needs to drive both timers and per-workflow claim renewal deterministically—no separate clock or drive mechanism for each.

This is also how the claim mechanism itself is tested: real `Engine.create({ ownership: 'workflow-lease' })` instances, each with its own mutable `getNow` closure, sharing one storage backend. "A claim expires" becomes advancing one engine's clock closure past the grace-adjusted deadline and calling `runMaintenance`/`runOnce()`—not a real `setTimeout` or `Bun.sleep`. `workflow-claim-deployment-scenarios.test.ts` runs two engines in one process on `MemoryStorage` through the deployment scenarios: rolling release, awaited shutdown, crash/reclaim, the exact expiry boundary, takeover isolation, and rollback inertness. The [multi-engine fencing suite](../../src/testing/multi-engine-fencing-scenarios.test-support.ts) runs each engine in its own Bun process, with its own connection to one SQLite file or one Postgres table. Each process's clock and maintenance ticks are set by the test through a control API. It covers concurrent starts, resumes and recovery, a stopped owner, a partitioned owner, and a renewal that fails once and recovers.

### Side effects

Fencing protects Weft's writes. It cannot retract a payment, email, or database update already accepted by another system. Continue using idempotency keys or external write fencing for activities. The workflow execution token and activity attempt token distinguish replaced runs and attempts; they are not a promise of exactly-once external execution.

## Deployment and shutdown

A rolling deployment within the same ownership mode can overlap processes. Await asynchronous engine disposal during a clean shutdown so release finishes before you close the storage connection. The `await using` declarations above dispose the engine before its storage because declarations are disposed in reverse order.

Synchronous disposal initiates cleanup but cannot wait for a durable release. Use it only when that weaker boundary is acceptable; crash recovery then depends on claim expiry and takeover.

Changing modes is a coordinated operation. Stop every writer, preserve a recoverable store snapshot, verify that no old engine can return, and deliberately reconcile the ownership-mode marker before starting the new topology. A `'lease'` marker and a `'workflow-lease'` marker are mutually exclusive. Do not remove a marker while engines are live.

An engine configured with `'none'` does not enforce the marker. The marker therefore cannot protect you from an older or misconfigured uncoordinated writer. Mixed deployments that ignore the selected fencing protocol are unsupported. A rollback must restore a consistent mode and topology, along with code capable of reading the stored state; changing a package version alone is insufficient.

## Troubleshooting ownership

| Symptom | Interpretation and next check |
| --- | --- |
| Construction rejects `conditionalBatch` | The selected adapter cannot provide the configured ownership boundary |
| `OwnershipModeMismatchError` | Another fenced topology established the store's mode; inspect deployment configuration before changing data |
| `WorkflowClaimUnavailableError` | This engine could not obtain the claim; another owner may legitimately be progressing the workflow |
| Repeated claim loss | Check event-loop pauses, maintenance cadence, and storage availability |
| Slow takeover | Check claim expiry and whether a replacement engine is actually running recovery or maintenance |
| A stale activity still affects an external system | That system needs its own idempotency or fencing check |

`getLeaseHealth()` is a process-local diagnostic for the store-wide lease. It is not a per-workflow ownership inventory or a fresh cross-process storage read. For that, per workflow, use [`engine.claimHolder(workflowId)`](#cross-process-claim-visibility)—a real durable-storage read, not a cached diagnostic. The per-workflow [claim recorder](../../src/core/engine/workflow-claim-metrics.ts) tracks bounded acquisition outcomes, active claims, and renewal failures internally; do not assume every internal counter is exposed by a server metrics endpoint.

The [ownership options](../../src/core/engine/ownership-options.ts), [bootstrap](../../src/core/engine/ownership-bootstrap.ts), and [single-process multi-engine regression tests](../../src/core/engine/workflow-lease-ownership.test.ts) are the source contracts. The [multi-engine fencing suite](../../src/testing/multi-engine-fencing-scenarios.test-support.ts) is the cross-process evidence. To verify the boundary after an ownership change, run:

```bash
bun test packages/weft/src/core/engine/workflow-lease-ownership.test.ts packages/weft/src/core/engine/ownership-mode-marker.test.ts packages/weft/src/core/engine/ownership-options.test.ts packages/weft/src/testing/multi-engine-fencing.integration.test.ts testing/weft-postgres/src/multi-engine-fencing-postgres.integration.test.ts
```

The Postgres fixture runs when `WEFT_TEST_POSTGRES_URL` names a server or `initdb` and `pg_ctl` are on `PATH`, and skips otherwise.
