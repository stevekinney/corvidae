# Bureau execution authority

Bureau joins application records to an execution engine. The application owns its request and UI state. Authentication establishes the principal. Bureau authorizes admission, records ownership and context identity, and exposes management views. In a durable composition, Weft owns the run's lifecycle and Operative owns its committed steps and transcript checkpoints. A caller carries the scoped run identity through these boundaries.

## Operations

| Operation | Owner and state source | Projection and reconciliation |
| --- | --- | --- |
| Start | Bureau authorizes the principal and admits the catalog invocation. The run-creation ledger records a caller-supplied command ID and its exact request. The durable engine records the run. | The returned task carries the registered run ID. An exact retry reads the same receipt. A changed request under the same principal and command ID is refused. A start receipt proves admission. Wait for the execution record to learn its result. |
| Session input | Bureau admits the command to the mailbox for the current session incarnation. Operative applies queued input at a step boundary and promotes its receipt with the committed transcript. | Admitted and applied are separate outcomes. Recovery delivers eligible commands in admission order. Expiry remains effective during recovery. Another live run of the same session can take queued input after a run ends. Settlement cancels undelivered input when the session has no live or starting run and removes the marker once the mailbox settles. |
| Steering | Bureau records the accepted change in the session's durable steering log. The run consumes the effective configuration at a step boundary. | Desired and applied configuration are separate facts. Recovery fails the run if it cannot fold valid steering for its current incarnation. The boot sweep removes steering for sessions that no longer exist. |
| Wait and result | The durable workflow record supplies terminal status and the result summary. Bureau reconstructs the full completed result from that summary and Operative's committed checkpoint when serving a task from durable storage. | `tasks.wait` returns the terminal workflow record. A waiter rejection while the workflow remains nonterminal propagates as an error. Manual maintenance refuses a pending wait, so the host can drive maintenance and read the workflow again. |
| Cancel | Bureau checks authorization and the operation that owns the run. The owning engine decides the durable transition. | The cancel operation distinguishes a requested cancellation, a prior terminal result, an unknown outcome, and cleanup. A post-call read must observe the durable cancellation before reporting it. Ordinary completion can win the race. An absent record stays absent. |
| Task lookup and events | Bureau's owner of record gates management reads. The task registry projects the run and its current waits into task views. Recovered runs use the owner already recorded for the run. | `bureau.tasks.get` returns the authorized task projection. A caller without access receives the same missing response as a caller who supplies an unknown task ID. Reconnect through the task and event APIs and re-read current state after a gap. |
| Schedule | The durable engine owns schedule definitions, revision checks, and each occurrence. Bureau authorizes changes and dispatches the configured agent when an occurrence fires. | Schedule summaries and events reflect the engine's records. A committed change with an outstanding publication is reconciled by the outbox. Each occurrence carries its own run identity. |
| Boot recovery | Weft enumerates and claims recoverable workflows. Bureau classifies the handles, restores applicable services, and attaches the corresponding live views. The owner of record survives this handoff. | A stored run retains its identity. The audit records the recovery actor separately. The recovery report distinguishes clean, partial, and failed passes. If handle enumeration fails, Bureau can still reconcile durable state it has already observed. |

The same operation may have different capabilities in a process-local composition. A caller should use the host's reported capability and preserve unsupported or unknown outcomes.

## Identities and storage boundaries

- Keep the Bureau's configured ID stable across durable restarts. Pass the scoped run or task ID, session reference, command ID, and principal through the Bureau facade or SDK. `tasks.workflow` and `tasks.wait` are the facade's durable read boundaries.
- The run-creation ledger and session input identity index use internal storage namespaces. Input IDs are indexed by principal, and delivery follows the current session incarnation. The mailbox's open-input marker supports scans and repair. A missing marker leaves the mailbox eligible for cleanup.
- The management projection refreshes review and liveness information for presentation. Use its published task fields for display. Workflows, receipts, and the audit trail are distinct sources with their own owners and retention.
- A Velveteen route owns its HTTP request handling. A caller using the Bureau SDK gets the generated operation contract, while the Bureau host supplies authorization, storage, and recovery. A route reuses the same scoped reference when retrieving a result after reconnect or restart.

## Focused witnesses

| Boundary | Test |
| --- | --- |
| Run-creation receipt and schedule reconciliation | [reserved-task-start.test.ts](../src/reserved-task-start.test.ts) and [schedule-transition-outbox.test.ts](../src/schedule-transition-outbox.test.ts) |
| Recovered owner and mounted terminal projection | [owner-of-record-recovery.test.ts](../src/owner-of-record-recovery.test.ts) |
| Terminal wait, result reconstruction and cancel races | [bureau-wait-for-durable-run.test.ts](../src/bureau-wait-for-durable-run.test.ts), [read-run-result.test.ts](../../operative/src/durable/read-run-result.test.ts), and the durable cancel resolution cases in [create-bureau.test.ts](../src/create-bureau.test.ts) |
| Mailbox expiry, delivery and cleanup | [session-input-expiry.test.ts](../src/session-input-expiry.test.ts), [session-input-run-end.test.ts](../src/session-input-run-end.test.ts), [session-input-settlement.test.ts](../src/session-input-settlement.test.ts), and [session-input-crash-recovery.integration.test.ts](../src/session-input-crash-recovery.integration.test.ts) |
| Current actor policy and steering recovery | [workspace-authority-recovery.test.ts](../src/workspace-authority-recovery.test.ts) and [steering-crash-recovery.integration.test.ts](../src/steering-crash-recovery.integration.test.ts) |
| Recovery during composition | [recovery-before-composition.test.ts](../src/recovery-before-composition.test.ts) |

The [runtime contracts](../../../documentation/runtime-contracts.md) describe lifecycle and cleanup across packages, and the [external control plane guide](./external-control-plane.md) describes authentication and transport policy.
