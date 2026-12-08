# Native Temporal agent step fixture

Run from the repository root after `bun install --frozen-lockfile`.

```sh
bun scripts/bun-test.ts applications/interborough/scripts/temporal-agent-step.integration.test.ts
```

The fixture uses the pinned Temporal TypeScript SDK 1.26.0 and a Node.js 22 or later Worker. The SDK starts an ordinary local Temporal development server and may download its matching CLI on the first run. Bun bundles the Worker entry and runs the isolated test. The model and tool use synthetic input and need no credentials.

The fixture recognizes the development server's generated cluster ID at startup and its queue reader's `shard status unknown` during shutdown. Node 24 can report `DEP0176` from the pinned SDK's Workflow bundler when it reads an old `fs` constant. The fixture checks the warning's stack origin and requires every other diagnostic, including Worker and replay errors, to be absent.

The Workflow schedules one Activity for each complete Operative generate-and-tools step. The first Activity calls an Armorer tool and returns the versioned conversation snapshot through Temporal's JSON payload converter. The next Activity rebuilds the agent and reads the stored tool value from the snapshot. The fixture checks two completed Activities on the exact Workflow Run and replays its History offline without another step or tool call.

The retry cases inject a failure after the synthetic tool ran. With one allowed attempt the Workflow reports failure and the tool's effect still exists. Allowing a second attempt runs the same Activity ID again and repeats the tool effect. Production retry eligibility depends on operation-scoped, durable tool receipts and reconciliation of uncertain outcomes.

The snapshot carries conversation data between steps. The Worker reconstructs its provider and tool definitions on each Activity. Each Activity owns its run-local hooks, step counters, budgets, and runtime state. Longer executions need a bounded history and payload strategy. This fixture qualifies the step boundary. Approval waits, cancellation, and adapter parity have separate qualification work.
