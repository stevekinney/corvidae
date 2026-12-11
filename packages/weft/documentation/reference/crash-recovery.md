# Crash recovery

Weft recovers a run from its checkpoint after the process stops. This page lists each recovery case the fixtures kill a real process for, or damage a database file for, with the result the engine guarantees, the fixture that proves it, and what an operator does when the case needs one. It covers one Bun engine on a durable SQLite file, the configuration the [operating contract](./operating-contract.md) calls candidate-stable.

A kill-point fixture starts a Bun process over an on-disk SQLite file, parks it at one chosen point, sends `SIGKILL`, reads the file from the test process, and starts a second process on the same file. The point is a test-only wrapper around the storage and the fixture's own activities. The engine has no hook for it, and no exported API or persisted format exists for it. The fixture and its entrypoint are in [`checkpoint-kill-points.integration.test.ts`](../../src/testing/checkpoint-kill-points.integration.test.ts) and [`checkpoint-kill-points.test-support.ts`](../../src/testing/checkpoint-kill-points.test-support.ts).

## What a checkpoint holds

A run's checkpoint at step N is written before the activity of step N dispatches, and it carries the results of the activities before it. An activity's result therefore becomes durable in the next step's checkpoint, in the same batch as that checkpoint's history entry, timeline entry, event-log append, and any staged reconciliation record. The last activity's result is committed with the run's terminal state. A kill before that batch loses the result of the activity that ran just before it, never the result of an earlier one.

## Recovery cases

| Case | Guaranteed result | Fixture | Repair |
| --- | --- | --- | --- |
| Killed before a step's checkpoint batch is written | The run resumes from the previous checkpoint. The activity whose result was lost runs again, no other activity does, and the final result equals an uninterrupted run. | [`checkpoint-kill-points.integration.test.ts`](../../src/testing/checkpoint-kill-points.integration.test.ts), "resumes from the previous checkpoint after a kill before the step batch is written" | None needed. Restart the process; `recoverAll()` resumes the run. |
| Killed after the batch commits, before post-commit pruning and the worker-upgrade record | The committed step stays. No activity runs again. The next commits prune the history to the configured limit, including the entry the missed prune would have deleted. | [`checkpoint-kill-points.integration.test.ts`](../../src/testing/checkpoint-kill-points.integration.test.ts), "re-executes no step after a kill once the batch committed, and a later commit converges the pruned history" | None needed for the history prune. No fixture covers the worker-upgrade record: none kills a run that has an auto-upgrade policy. |
| Killed inside the storage transaction | No part of the step's checkpoint is visible after restart. The file holds the previous checkpoint, a valid event log, and no history entry for the lost step. | [`checkpoint-kill-points.integration.test.ts`](../../src/testing/checkpoint-kill-points.integration.test.ts), "shows no partial checkpoint after a kill inside the storage transaction"; the adapter alone: [`mid-transaction-kill.integration.test.ts`](../../../storage-bun-sqlite/src/durability/mid-transaction-kill.integration.test.ts) | None needed. SQLite rolls the open transaction back when the file is next opened. |
| A keyed activity's effect happened and its result did not persist; its verifier finds the effect | The activity does not run again, the effect counter stays at one, and the engine records the activity as completed under its idempotency key. | [`checkpoint-kill-points.integration.test.ts`](../../src/testing/checkpoint-kill-points.integration.test.ts), "keeps a keyed activity effect at one when a reconciliation verifier records it completed" | None needed. |
| A keyed activity's effect happened and its verifier answers `not-completed` | The activity dispatches again with the same idempotency key and the next attempt token. A receiver that dedupes on the key sees the effect once. | [`checkpoint-kill-points.integration.test.ts`](../../src/testing/checkpoint-kill-points.integration.test.ts), "retries a keyed activity with the same idempotency key and a new attempt token" | None needed when the receiver dedupes on the key. A fence on the attempt token alone does not help here: the new dispatch carries a higher attempt number, so the receiver accepts it and the effect happens twice. Reconciling that is the receiving system's job. |
| A keyed activity has a prior dispatch marker and no verifier, or the verifier answers `indeterminate` or `completed-result-unavailable` | The engine fails closed with `ActivityReconciliationIndeterminateError` and does not dispatch the activity again. | [`operations-activity.test.ts`](../../src/core/engine/operations-activity.test.ts), "fails closed when a keyed activity has a prior started record and no verifier" and "does not redispatch when verifier state is unavailable or indeterminate" | No repair tool. Settle the effect in the external system, then resume with a verifier that returns `not-completed` or `completed-with-result`. |
| An unkeyed activity's effect happened and its result did not persist | The activity runs exactly once more, and the final result equals an uninterrupted run. The effect happened twice, because nothing recorded the first. | [`checkpoint-kill-points.integration.test.ts`](../../src/testing/checkpoint-kill-points.integration.test.ts), "runs an unkeyed activity exactly once more after a kill before its result persists" | No repair tool. Make the activity safe to run twice, or give it an idempotency key. |
| A checkpoint row is truncated, empty, or garbage | `recoverAll()` fails only that run, with status `failed` and `PersistedDataCorruptError` naming the row. Other runs recover. | [`checkpoint-decode-recovery.test.ts`](../../src/core/engine/checkpoint-decode-recovery.test.ts), "fails only the run whose checkpoint row is truncated" (and `garbage`, `empty`) | No repair tool. Fork from the last intact history entry, or restore the database file from a backup taken before the engine failed the run. See [Repair procedures](#repair-procedures). |
| A checkpoint row has a newer schema version than the engine reads | `recoverAll()` rejects with `CheckpointSchemaVersionError`. The run stays `running` and untouched, and restoring the row lets the next `recoverAll()` resume it. | [`checkpoint-decode-recovery.test.ts`](../../src/core/engine/checkpoint-decode-recovery.test.ts), "stops recovery with CheckpointSchemaVersionError, leaves the run untouched, and recovers once the row is restored" | No repair tool. Start the host with a Weft version that reads the schema, or restore the row. |
| The database holds a different persisted-data schema version | `Engine.create()` rejects with `PersistedDataIncompatibleError` carrying `foundVersion` and `expectedVersion`. No run is touched. | [`checkpoint-decode-recovery.test.ts`](../../src/core/engine/checkpoint-decode-recovery.test.ts), "refuses to open a file stamped with another persisted-data schema version" | No repair tool. Delete the database or start from fresh storage; the engine never reshapes a database in place. |
| An event-log row no longer decodes | Recovery fails only that run, with `PersistedDataCorruptError` naming the row, because recovery reads checkpoint replay data from the event log. `verifyEventLog` reports the first invalid sequence. | [`checkpoint-decode-recovery.test.ts`](../../src/core/engine/checkpoint-decode-recovery.test.ts), "fails only the run whose event row no longer decodes and recovers the healthy run" and "reports the sequence of a row that no longer decodes" | No repair tool, and the CLI does not call `verifyEventLog`. Restore the database file from a backup taken before the engine failed the run. |
| An event-log row decodes but was rewritten | Recovery proceeds, because only `verifyEventLog` checks the hash chain. It reports the first sequence whose link no longer matches. | [`checkpoint-decode-recovery.test.ts`](../../src/core/engine/checkpoint-decode-recovery.test.ts), "recovers a run whose event row was rewritten, because only verifyEventLog checks the chain" and "reports the first sequence whose chain link no longer matches a rewritten row" | No repair tool. Treat the report as evidence of tampering and restore from a backup taken before it. |

## Repair procedures

Weft ships no repair command, and no CLI command rewrites or verifies persisted rows. Each procedure below uses the engine API and the storage adapter.

### A run failed with `PersistedDataCorruptError`

The run's `error` field names the damaged key: `wf:<id>:ckpt` for the checkpoint row, `ev:<id>:<sequence>` for an event row.

1. Treat the run as failed. The engine has already marked it `failed` and recovered the other runs. Writing the intact row back into the current file does not revive it: `recoverAll()` and `engine.resume(id)` both refuse a `failed` run. The [restore fixture](../../src/core/engine/checkpoint-decode-recovery.test.ts) ("does not revive a failed run when its row is restored in place") shows it.
2. If a backup or point-in-time copy of the database file from before the engine failed the run exists, start the host on that copy instead. Nothing in Weft restores a file for you.
3. Otherwise, when `checkpointHistory` is enabled (it defaults to ten entries), fork the run from a history entry. `engine.listCheckpoints(id)` lists the entries, newest first, and `engine.fork(id, { fromStep })` starts a new run from one. The new run has a new id, and the failed run stays in the store as evidence. The [fork fixture](../../src/core/engine/checkpoint-decode-recovery.test.ts) ("forks a new run from the last intact checkpoint history entry") shows it finishing.

### Verifying an event log

`verifyEventLog(storage, workflowId)` walks the hash chain and returns `{ valid: true }` or `{ valid: false, firstInvalidSequence }`. A row that no longer decodes, or no longer has an event's shape, is reported at the sequence the chain expected next. The engine never calls it, so schedule it from the host when tampering matters. The report names the first link that no longer matches, and the altered row can be the one just before it: the fixture rewrites row 0 and gets `firstInvalidSequence: 1`. Restore the file from a backup taken before the first altered row was written.

### A newer checkpoint schema

`recoverAll()` rejects with `CheckpointSchemaVersionError` and leaves the run `running`, unlike a damaged row, so it can still be recovered. It does not isolate the run, because a newer engine wrote the row and failing the run would destroy work an upgraded host can read. Run the host with the Weft version that wrote the data, or restore the row from before the upgrade, then call `recoverAll()` on a new engine. The [schema version fixture](../../src/core/engine/checkpoint-decode-recovery.test.ts) shows the restore.

## Writing activities that stay correct under at-least-once dispatch

Weft dispatches an activity again when it cannot prove that the first dispatch finished and persisted its result. It never promises exactly once for an external effect. Three tools make a repeated dispatch harmless.

**Idempotency keys.** Give the activity an `idempotencyKey` derived from its input, or pass one in the call options. Derive it from stable input only, never from the clock or a random value, so every attempt computes the same key. The engine claims a started marker for the key before it dispatches and completes the marker in the commit that persists the result. Send the key to the receiving system and let it dedupe on it. The [kill-point fixture](../../src/testing/checkpoint-kill-points.integration.test.ts) shows the receiver performing the effect once across two dispatches.

**Attempt tokens.** `context.activityAttemptToken` is `<workflow execution token>:activity:<step>:<attempt>`. The run part stays the same across a recovery of the same run, and the attempt number grows by one for each dispatch the engine records. Store the largest attempt number the receiver has accepted for a key and reject a lower one, so a late completion from an old attempt cannot overwrite a newer one. This stops a stale attempt only; it does not stop a newer attempt from repeating an effect an older one already performed, which is what deduplicating on the idempotency key is for. The retry fixture asserts the same key, the same run prefix, and attempt numbers one then two. The [execution token tests](../../src/core/engine/execution-tokens.test.ts) cover how the run part behaves when a stable workflow id is replaced.

**Reconciliation verifiers.** Add a `verify` function. Before it dispatches an activity that has a started marker, the engine calls it with `context.phase === 'pre-dispatch-reconciliation'`, the idempotency key, and the recorded attempt. Return `{ status: 'completed-with-result', result }` when the receiver shows the effect happened, and `'not-completed'` when it shows it did not. Return `'indeterminate'` or `'completed-result-unavailable'` to stop the run for an operator. Any other value, and a throw, also fail closed. For the post-execution phase, `context.phase === 'post-execution-validation'`, return a boolean.

```typescript
import { activity } from '@lostgradient/weft';

type ChargeInput = { orderId: string; amount: number };

declare function findCharge(key: string): Promise<{ receipt: string } | undefined>;
declare function createCharge(request: {
  key: string;
  attemptToken: string;
  amount: number;
}): Promise<{ receipt: string }>;

export const chargeCard = activity({
  name: 'chargeCard',
  idempotencyKey: (input: ChargeInput) => `charge:${input.orderId}`,
  execute: async (input: ChargeInput, context) => {
    const charge = await createCharge({
      key: `charge:${input.orderId}`,
      attemptToken: context?.activityAttemptToken ?? '',
      amount: input.amount,
    });
    return charge.receipt;
  },
  verify: async (_result, context) => {
    if (context?.phase !== 'pre-dispatch-reconciliation') return true;
    const found = await findCharge(context.idempotencyKey ?? '');
    return found === undefined
      ? 'not-completed'
      : ({ status: 'completed-with-result', result: found.receipt } as const);
  },
});
```

An activity with none of the three runs again after a crash and repeats its effect. The unkeyed row of the table is that case. The in-process variants of the keyed rows are in [`operations-activity.test.ts`](../../src/core/engine/operations-activity.test.ts) and [`crash-recovery.test.ts`](../../src/core/crash-recovery.test.ts).
