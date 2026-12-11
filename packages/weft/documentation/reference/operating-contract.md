# Weft release and operating contract

Weft is pre-1.0. The candidate-stable deployment is one Bun engine using durable SQLite storage with automatic maintenance. Its contract covers workflow checkpoints, recovery of registered workflows, durable timers, and the activity retry rules below. Candidate-stable describes the deployment people can try today. The 1.0 compatibility promise is still pending.

## Runtime and storage

| Configuration | Availability and qualification |
| --- | --- |
| Bun server with local SQLite | Published Weft 0.30.1 declares Bun 1.3.13 or newer and exposes `@lostgradient/weft/storage/bun-sqlite`. The [Bun restart fixture](../../src/server/bun-watch-restart.integration.test.ts) verifies recovery over HTTP from the same SQLite file. |
| Node with an injected server host | Experimental source configuration. The workspace exports `nodeServerHost` at `@lostgradient/weft/node`. The [Node integration fixture](../../src/server/node-runtime.integration.test.ts) verifies REST, remote worker activities, SSE, and MCP with `MemoryStorage`. Weft 0.30.1 lacks this entry point. Durable Node server deployments require separate qualification. |
| SQLite-backed Cloudflare Durable Object | Experimental. The [workerd fixture](../../../../testing/weft-cloudflare/src/weft-durable-object.workerd.integration.test.ts) runs one engine per object with `nodejs_compat`, SQLite, default ownership, and alarm-driven manual maintenance. It exercises durable timers, activities, and recovery after eviction. |
| Browser or request-scoped surfaces | Experimental. IndexedDB, WebExtension storage, and the Service Worker runtime require real-browser qualification in a required CI check before promotion. The request-scoped worker, authoring, and A2A entry points have [workerd coverage](../../src/worker/workerd.integration.test.ts). A request-scoped import alone provides no long-lived engine or server. |
| In-memory or custom storage | Use `MemoryStorage` when restart loss is acceptable. Other adapters require qualification for the intended host, persistence, and ownership mode. An adapter reporting ephemeral persistence cannot support durable recovery. |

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

Use `backgroundTasks: 'manual'` when the host cannot keep engine-lifetime timers running. The host must call and await `engine.runMaintenance()` on a recurring wake-up to drive due timers, scheduled starts, and other maintenance. The Cloudflare fixture seeds the first alarm and rearms while workflows are open. Other hosts must also wake for scheduled work they accept, including work due when there are no open workflows.

Unsupported configurations include multiple engines accessing the same storage scope in `'none'`, mixed or unfenced writers on a leased store, lease modes on a backend without cross-contender atomic conditional writes, `'lease'` with manual maintenance, and `'workflow-lease'` with `detectSecondInstance: true`. The ownership marker rejects conflicting fenced modes. An unfenced writer ignores that marker, so deployment infrastructure must enforce the topology.

See the [shared-store guide](../guides/shared-store-ownership.md) for deployment, renewal, and rollback. The [ownership tests](../../src/core/engine/ownership-options.test.ts), [mode-marker tests](../../src/core/engine/ownership-mode-marker.test.ts), and [two-engine scenarios](../../src/core/engine/workflow-claim-deployment-scenarios.test.ts) exercise option rejection, fencing, and takeover.
