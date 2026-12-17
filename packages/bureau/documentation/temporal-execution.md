# Temporal-backed Bureau execution

Install the source archive for a [Bureau Temporal release](https://github.com/stevekinney/corvidae/releases) and run `bun install --frozen-lockfile` in its extracted root. Use the release's Bun and Node versions and keep the host, Worker, Workflow source, and lockfile on the same revision. The driver ships as a Corvidae source workspace. The public Bureau SDK is the client for the host's served operation catalog. The Temporal integration is an in-process host API under `bureau.execution`.

## Compose the host and Worker

Give `createBureau` a stable `id` and set `execution` to `createTemporalBureauExecution({ client, taskQueue, resolveAgent })` from `@lostgradient/bureau/temporal`. Supply a Temporal client for the host's namespace. Derive the principal from trusted host authentication and use the same Bureau ID across restarts. Keep namespace write access with trusted hosts and Workers.

Run a Node Worker in the same namespace and task queue. Resolve `@lostgradient/bureau/temporal/workflow` as the Worker Workflow entry. Register the Activities from `createTemporalSessionActivities` from `@lostgradient/bureau/temporal`. The host resolver selects an admitted agent revision. The Worker resolver loads that exact revision and provides its generation, toolbox, and other Activity dependencies. The [installed-source smoke test](../src/temporal/session-scenario.test-support.ts) shows the composition with deterministic providers.

## Supported operations

| Capability | Behavior |
| --- | --- |
| Session | Start a new owner-scoped session with a message or supplied conversation. The admission receipt carries the application session reference and exact Workflow Run reference. |
| Input and results | Queue or steer input at step boundaries, with up to 64 retained inputs per Run. Each whole-step Activity runs Operative generation and tools. Temporal commits the conversation checkpoint and promoted input receipts together. Tool results cross the Activity boundary as JSON snapshots. |
| Review | A definition with `reviewBeforeStart` holds the first step for an owner decision. Use the review ID and revision returned by `wait` and send `review` with a stable decision ID. |
| Scheduling | Admit one UTC occurrence using `schedule`. Use `scheduleOccurrence` to resolve the reference for the original Run chosen by Temporal. |
| Goal attempt | With `authorizeGoalAttempt` and a Worker `resolveValidator`, admit the initial attempt of an authorized goal. Use `goalAttemptVerdict` to read the pinned validator's verdict. Full goal orchestration reports `unverified`. |
| Guardrails | Every tool call passes the guardrails of the session's pinned agent revision before it runs, as on Weft. A refused call does not run, and its result is a `GUARDRAIL_BLOCKED` error that names the guardrail. A taint one step raises holds for the session's later steps. |
| Memory | A session recalls governed memory on its first step and remembers the answer of each step that calls no tool, as a Weft-backed Bureau does. Memory belongs to the session's principal in the Bureau's scope, and the agent is its collection. |

The Worker resolver returns the pinned revision's own guardrails as `guardrails`, with its owner-file and plugin additions as `additionalGuardrails`. A revision changes whenever its guardrails change, so a session keeps the guardrails it was admitted with. Give `createTemporalSessionActivities` a `guardrails` policy to govern agents that declare none of their own: a configuration replaces Operative's preset and `false` opts them out. An agent's own declaration takes precedence over that policy, and the preset applies when neither is set. Guardrails that cannot be built fail the step with the non-retryable `BUREAU_GUARDRAILS_UNAVAILABLE` before any tool runs.

For memory, give `createTemporalSessionActivities` the Worker's `GovernedMemory` as `memory`, and optionally the deployment's grant as `memoryAuthority`. The host supplies it, built over storage that the host process's `bureau.memory` and every Worker process can reach, such as one shared database: an entry a session remembers on one Worker is recalled by a later session on another, and an entry written through `bureau.memory` is recalled by a session. A Worker given no memory attaches no memory behavior. A recall that a memory detector flags at or above the taint threshold taints the session with provenance `recalled-memory`, as on Weft, even when no guardrails are in force: the threshold is the one the agent declares in its own guardrails, then the Worker policy's, then `DEFAULT_TAINT_THRESHOLD`. The step that recalled keeps the guardrails it started with, and the session's later steps run tainted, with the escalated checks that taint turns on. Every recall's guardrails are told whether the session is tainted. The recall quarantines the flagged record, so a later attempt of the step cannot find it again: with a saved-result store, the taint is written to the store, for the session's principal and that step of the Run, before the recall returns, and every attempt of the step starts from it and reports it, so a retried step still taints the session. A taint that cannot be written fails the step with `BUREAU_STEP_TAINT_UNRECORDED` before it generates. A Worker given no saved-result store makes one attempt of each step, so it keeps the taint in the attempt alone. A step's recalled evidence travels in its result, so it stays in the Run's Workflow history after a later deletion of the entry.

A step runs again when its attempt fails or its Worker stops reporting, up to three attempts in all, all within an hour of the Workflow scheduling the step; the goal validator makes one. To let a step run again, give `createTemporalSessionActivities` a saved-result store as `savedResults`, an Armorer `ToolResultCache` whose `claimStarted` compares and sets across every Worker process, such as one over a shared database. Bureau wraps the resolved toolbox with `withToolboxIdempotency` itself, so a tool's saved result belongs to the session's principal in the Bureau's scope and is reused by that principal's later calls with the same key. A tool is repeat-safe when it declares its own `idempotencyKey`: a later attempt returns its saved result instead of running it again. A toolbox the resolver wrapped itself does not count. Each attempt first records itself in the store, before it resolves the agent or does anything else that can fail, and a later attempt runs only when every earlier attempt of the step did, so an attempt that fails before it generates, such as one whose agent could not be resolved, is simply tried again. Before the first tool runs, a step records the calls it asks for, and a later attempt must ask for the same calls, in the same order with the same arguments. A step that calls any other tool keeps one attempt.

Bureau writes every record of a step with a lifetime of a day: the attempt records, the call list and the taint record (one each for each step of each Run), each saved result, and the started entry of each repeat-safe call. Expiring them is the host's store's responsibility, not Bureau's. A store that expires them must keep each one for at least that day; a step's attempts all end within the hour, so no attempt runs after a record it reads has expired. A store can also keep them longer or never expire them: Armorer's `createToolResultCache` expires a saved result after its day, but never expires a started entry, which each of the other records is. Remove those as the host's retention allows.

A repeat-safe call refused before it ran, for validation, permission, an unavailable or missing tool, or a conflict, clears its key. A repeat-safe call that ends in any other error, such as an internal, transient or timeout error, whether returned or thrown, saves no result and leaves its key started until the host's store removes that entry. Until then, a later call by the same principal with the same key does not run, and its step fails with `BUREAU_STEP_TOOL_OUTCOME_UNKNOWN`, because a started entry with no saved result fails closed. In a store that never expires started entries, such as `createToolResultCache`, that principal's key fails so until the host removes the entry.

An attempt refused before its calls (`BUREAU_STEP_NOT_REPEATABLE`, `BUREAU_STEP_CALLS_CHANGED`, `BUREAU_STEP_CALLS_UNRECORDED` or `BUREAU_STEP_TAINT_UNRECORDED`) runs none of them. A call whose key another call started without saving a result does not run, but the step's other calls in that attempt still run before the step fails with `BUREAU_STEP_TOOL_OUTCOME_UNKNOWN`. Either way the step fails without another attempt. These are the failures that end a step, Bureau's own and the Temporal SDK's `NotFoundError`, which ends it only once every attempt has met it:

| Failure | Cause |
| --- | --- |
| `BUREAU_STEP_NOT_REPEATABLE` | The step called a tool that is not repeat-safe, the Worker has no saved-result store, or an earlier attempt ran on a Worker that recorded nothing: one given no store, or one from before step retries. |
| `BUREAU_STEP_CALLS_CHANGED` | The attempt asked for other calls than the first. |
| `BUREAU_STEP_TOOL_OUTCOME_UNKNOWN` | A call with the same key started earlier, in this step or in another session of the principal's, and saved no result, so its effect is unknown. The step's other calls in the attempt can have run. This one can also end a first attempt. |
| `BUREAU_STEP_CALLS_UNRECORDED` | The store could not record or read the step's attempt or calls, so no tool ran. This one can also end a first attempt. |
| `BUREAU_STEP_TAINT_UNRECORDED` | The store could not record, or read back, the session taint a flagged recall raised in the step, so no tool ran in the attempt. This one can also end a first attempt. |
| `NotFoundError` | Every attempt of the step reached a Worker from before step retries, which does not register `bureauRetryingAgentStep` and ran nothing. The SDK retries this failure, so each such attempt uses up one of the three. |

A step that may run again is scheduled as its own Activity type, `bureauRetryingAgentStep`. Every Worker with step retries registers it, with or without a saved-result store, and a Worker from before step retries does not. Such a Worker fails an attempt it receives with the SDK's retryable `NotFoundError`, without running it, and that uses up one of the step's attempts. The next attempt that reaches an upgraded Worker then fails with `BUREAU_STEP_NOT_REPEATABLE`, because the old Worker recorded nothing, and a step whose every attempt reaches an old Worker fails with `NotFoundError`. An attempt on a Worker given no saved-result store runs its tools unguarded, so a later attempt of that step fails with `BUREAU_STEP_NOT_REPEATABLE` too. Before Runs start on the new Workflow code, upgrade every Worker on the task queue and give each one the same saved-result store; a step that reaches an older or storeless Worker fails rather than risk repeating an effect.

`bureau.execution.capabilities` reports seventeen keys, each `supported`, `unsupported` or `unverified`. An operation key describes a driver call. A feature key describes what a session on that engine can use, not whether this Bureau configured it.

| Keys | Meaning | Temporal driver |
| --- | --- | --- |
| `start`, `input`, `wait`, `cancel`, `result`, `review`, `schedule` | Operation keys: the driver call is served. | `supported` |
| `goalAttempt` | Operation key: the initial attempt of an authorized goal. | `supported` with `authorizeGoalAttempt`, otherwise `unsupported` |
| `goal` | Operation key: full goal orchestration. | `unverified` |
| `memory`, `guardrails` | Feature keys: the engine provides memory and applies guardrails to a session. | `supported` |
| `toolApproval`, `expiringWait`, `recurringSchedule`, `childAgents`, `tasks`, `existingContext` | Feature keys: the engine provides tool approval, an expiring human wait, a repeating schedule, child agents, tasks, and an existing context for a session. | `unsupported` |

A Bureau built with the Temporal driver still exposes `reviews`, `schedules`, `contexts` and `tasks`. Read an `unsupported` feature key as the statement that these services do not apply to a Temporal session; they belong to the configured Weft application services. The Weft driver reports every feature key `supported` when its `start` key is `supported`. Compare the keys before starting sessions on another engine.

Existing Weft sessions stay on their original host. Continue using the configured Weft application services for fleet management, the standard review catalog, recurring schedules, and goal control. Start fresh Temporal sessions through `bureau.execution`.

## Recover and upgrade

1. Persist the full admitted reference and the original command ID and payload. After a host restart, reconnect to the same namespace and Bureau ID and query that reference as the same owner. Repeat an uncertain start, input, or review using the original ID and intent. Corrected intent needs a new ID.
2. Keep a compatible Worker available for receipt and wait queries, including closed histories within Temporal's retention window. Preserve the admitted agent and validator revisions while their runs can need those Activities. Missing definitions fail the Activity. Restore revision coverage before admitting more work.
3. If a Run fails or its Activity result is lost, inspect its exact history, last committed result and input receipts before starting another Run. A step repeats only as described above, and a Run started before Bureau Temporal repeated steps keeps one attempt per step. A provider or tool effect can complete before the corresponding checkpoint, so reconcile that effect with its owning system before retrying at the application level.
4. Request cancellation using the original Run reference. Read back the cancellation state and last committed result before treating the Run as settled. A canceled Run can retain earlier completed steps.
5. Replay representative retained histories before upgrading Workflow code. Drain in-flight runs on a compatible Worker or keep that Worker serving their task queue while fresh runs use the replacement. When the upgrade adds step retries, no Worker from before it may serve a task queue on which new Runs start: start new Runs on a task queue that only upgraded Workers, each with the saved-result store, serve, or replace every Worker before new Runs start. Keep release and revision identifiers available for recovery.

## Verify an installation

From a freshly extracted source archive, run the smoke test after the frozen install:

```sh
cd packages/bureau
bun ../../scripts/bun-test.ts src/temporal/session.integration.test.ts
```

The test resolves the installed Bureau exports, starts an ordinary local Temporal server and a native Node Worker, and exercises the supported journey with deterministic providers. It verifies ownership, mailbox and review receipts, committed results, exact Run cancellation, a native scheduled occurrence, an initial goal verdict, guardrail refusals and session taint, owner-partitioned memory across a Worker restart, and Workflow history replay.

## Keep recorded histories replaying

The [history recorded by Bureau Temporal 0.1.0](../src/temporal/fixtures/bureau-temporal-0.1.0-session-history.json) (tag `bureau-temporal-v0.1.0`, commit `c21a500f10be2fa4b9bf9aec144dc90438aecaa6`) is checked in beside the driver's tests. The smoke test replays it against the current Workflow code, and a nondeterminism error fails the test. A change to the Workflow must keep that history replaying, so put changed Workflow behavior behind Temporal patching (`patched` and `deprecatePatch`) instead of editing the order of its commands. Never regenerate the recorded history from current code: it is the evidence that a Run started on 0.1.0 still resumes.
