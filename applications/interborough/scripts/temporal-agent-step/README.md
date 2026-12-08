# Native Temporal agent step fixture

Run from the repository root after `bun install --frozen-lockfile`.

```sh
bun scripts/bun-test.ts applications/interborough/scripts/temporal-agent-step.integration.test.ts
```

The fixture uses the pinned Temporal TypeScript SDK 1.26.0 and a Node.js 22 or later Worker. The SDK starts an ordinary local Temporal development server and may download its matching CLI on the first run. Bun bundles the Worker entry and runs the isolated test. The model and tool use synthetic input and need no credentials.

The fixture recognizes the development server's generated cluster ID at startup and its queue reader's `shard status unknown` during shutdown. Node 24 can report `DEP0176` from the pinned SDK's Workflow bundler when it reads an old `fs` constant. The fixture checks the warning's stack origin and requires every other diagnostic, including Worker and replay errors, to be absent.

The Workflow schedules one Activity for each complete Operative generate-and-tools step. The first Activity calls an Armorer tool and returns the versioned conversation snapshot through Temporal's JSON payload converter. The next Activity rebuilds the agent and reads the stored tool value from the snapshot. The fixture checks two completed Activities on the exact Workflow Run and replays its History offline without another step or tool call.

The retry cases inject a failure after the synthetic tool ran. With one allowed attempt the Workflow reports failure and the tool's effect still exists. Allowing a second attempt runs the same Activity ID again and repeats the tool effect. Production retry eligibility depends on operation-scoped, durable tool receipts and reconciliation of uncertain outcomes.

The snapshot carries conversation data between steps. The Worker reconstructs its provider and tool definitions on each Activity. Each Activity owns its run-local hooks, step counters, budgets, and runtime state. History rollover, Worker upgrades, and cross-engine parity have separate qualification work.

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
