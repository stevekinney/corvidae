# Native Temporal agent step fixture

Run from the repository root after `bun install --frozen-lockfile`.

```sh
bun scripts/bun-test.ts applications/interborough/scripts/temporal-agent-step.integration.test.ts
```

The fixture uses the pinned Temporal TypeScript SDK 1.26.0 and a Node.js 22 or later Worker. The SDK starts an ordinary local Temporal development server and may download its matching CLI on the first run. Bun bundles the Worker entry and runs the isolated test. The model and tool use synthetic input and need no credentials.

The fixture recognizes the development server's generated cluster ID and initialization messages from its local single-shard queue readers before readiness. It also recognizes the queue reader's `shard status unknown` during shutdown. While Workers run, it recognizes the server's `unable to add metrics baggage to gRPC trailer` error with `SendHeader called multiple times`: an RPC's stream closed as its handler returned, and the handler's result stands. Node 24 can report `DEP0176` from the pinned SDK's Workflow bundler when it reads an old `fs` constant. The fixture checks the warning's stack origin and requires every other diagnostic, including Worker and replay errors, to be absent.

The Workflow schedules one Activity for each complete Operative generate-and-tools step. The first Activity calls an Armorer tool and returns the versioned conversation snapshot through Temporal's JSON payload converter. The next Activity rebuilds the agent and reads the stored tool value from the snapshot. The fixture checks two completed Activities on the exact Workflow Run and replays its History offline without another step or tool call.

The retry cases inject a failure after the synthetic tool ran. With one allowed attempt the Workflow reports failure and the tool's effect still exists. Allowing a second attempt runs the same Activity ID again and repeats the tool effect. Production retry eligibility depends on operation-scoped, durable tool receipts and reconciliation of uncertain outcomes.

The snapshot carries conversation data between steps. The Worker reconstructs its provider and tool definitions on each Activity. Each Activity owns its run-local hooks, step counters, budgets, and runtime state. Cross-engine parity has separate qualification work.

## Deploy the installed example

The [standalone Node example](example/README.md) runs the same whole-step boundary using exact public registry dependencies. Its isolated test installs the example outside the workspace, starts a separate Worker and client, and replays the resulting native History.

## Lifecycle and identity

The fixture keeps the application session ID alongside the exact Temporal Workflow ID and Run ID returned by the configured client's namespace. Calls use those exact execution IDs, and result reads stay on the selected Run. A second run for the same session has a separate command inbox. [Workflow handles](https://typescript.temporal.io/api/interfaces/client.WorkflowHandle)

| Operation | Native mapping and observed result |
| --- | --- |
| Input | A Workflow Update admits an input into the current run's inbox. A Query reads the admitted list. Concurrent and sequential retries return the original receipt, and the child sees each accepted input once in order. |
| Approval | An Update carries a command ID, review ID and review revision. A stale revision leaves the review pending. A matching approval lets the Workflow continue, and a denial completes the Workflow without a tool step. |
| Timer and child | The approved run awaits a native Timer before starting a child with the same session ID and its own Workflow and Run IDs. The child runs the existing two-step Activity fixture. Its committed result returns to the parent, and the parent History records the native identities and timer. |
| Cancel | The client cancels the exact parked Run and observes its terminal cancellation. The older Run with the same session and Workflow IDs retains its completed result. |
| Schedule | A paused native Schedule accepts two manual occurrences. Each reports the original Schedule ID and its own exact execution identity, and both retain the application session ID. |

The Update ID is derived from the caller's command ID and canonical payload. The workflow keeps the original receipt under the caller's command ID. An exact retry can reuse the native Update outcome, while a changed payload reaches the workflow and receives a conflict. The admission receipt precedes execution. Read the exact Run to learn whether the operation completed. Offline replay uses the parent History and its Workflow ID to reconstruct the same child identity. Replay leaves the tool call count unchanged. [Temporal Updates](https://docs.temporal.io/develop/typescript/workflows/message-passing) [Temporal Schedules](https://docs.temporal.io/develop/typescript/workflows/schedules)

## History rollover and worker upgrade

At the completed Activity boundary, the Workflow checks Temporal's recommendation to continue as new and its configured History event limit. The fixture uses a small limit to exercise the same branch after one committed step. Continue-As-New carries the session ID, original Run ID, pinned definition revision, and committed conversation snapshot. The native History in each Run records the other Run's exact identity. [Continue-As-New](https://docs.temporal.io/develop/typescript/workflows/continue-as-new)

The original Worker stops before the compatible Worker starts polling the successor queue. The new Worker supports the original definition and uses its revised default for new sessions. The continued Run uses the original revision and resumes from the snapshot without repeating the synthetic tool call. The fixture replays the original histories on both Worker bundles and the successor histories on the replacement bundle. Replay does not run Activities. [Workflow patching](https://docs.temporal.io/develop/typescript/workflows/versioning)

A second successor holds a fixture resource after resuming. The client cancels that exact Run. The Workflow releases the resource in a non-cancellable scope, and native History records the cleanup Activity completion before the cancellation closes the Run. Keep the predecessor Worker available for the old queue before the handoff. Once a successor has started on the replacement queue, keep a compatible Worker and its pinned definitions available for those histories. The fixture exercises this two-queue handoff with a local development server.

## Worker loss and uncertain outcomes

An Activity Worker in a separate Node process runs the synthetic Operative tool, records the effect in a test provider journal, and dies before it can report the Activity result. The development server stays up. A replacement Worker executes attempt two with the same Activity ID and application operation ID. The test provider returns the saved receipt, so the journal records two Activity attempts and one effect. The earlier non-idempotent control records a repeated effect when the operation has no provider receipt to reuse.

A client sends an input Update before the crash, waits for native acceptance and never reads its outcome. The replacement Workflow Worker returns the original receipt when the caller repeats the same command. A payload change for that command ID receives a conflict. The inbox contains one input and native History contains one completion for the original Update identity.

The test provider can also accept an effect and stop reporting its outcome. The Activity returns a non-retryable failure that the Workflow reports as needing reconciliation. History and the provider journal record one attempt. Offline replay of the successful recovery and the unknown outcome leaves the journal unchanged. The hosted fixture uses synthetic provider data. Real providers need their own durable idempotency or outcome lookup before an application can rely on the same operation identity. [Activity failures and retries](https://docs.temporal.io/develop/typescript/activities/timeouts)

## Exact-action approval

The [installed example](example/README.md#approve-the-exact-call) also gates its tool behind the `sempiternal-web` approval protocol. `approval-deployment.integration.test.ts` installs it outside the workspace and runs two scenarios: decisions, duplicates and closures, then a Worker killed while the test's loopback provider holds its answer. It needs PostgreSQL, from `WEFT_TEST_POSTGRES_URL` or from `initdb` and `pg_ctl` on `PATH`, and fails without one.

```sh
bun scripts/bun-test.ts applications/interborough/scripts/temporal-agent-step/approval-deployment.integration.test.ts
```
