# Backchannel

This package runs on Cloudflare Workers with `nodejs_compat`. Supply a WebSocketPair-backed socket for JSON-RPC WebSocket operations.

`@lostgradient/backchannel` is the transport-neutral operation layer that Weft, Bureau and Interborough share. An operation is defined once, with its input and output schemas, its access policy and the faults it can raise. The layer then serves it over REST, JSON-RPC (HTTP, WebSocket and stdio) and Server-Sent Events, and generates its OpenAPI, OpenRPC and AsyncAPI documents from the catalog. It imports no Bun or Node API, so any host that can hand it a `Request`, a socket or a pair of streams can serve a catalog.

## Workspace usage

Declare `"@lostgradient/backchannel": "workspace:*"` in the consuming workspace's dependencies. Install dependencies from the Corvidae root with `bun install`. The package exports TypeScript source directly and has no build or publication step.

## Entries

- `@lostgradient/backchannel` is the public surface: `defineOperation`, `createOperationHandler`, the fault model, principals and authorization scopes, the authentication helpers, the replay-and-live feed and the document generators.
- `@lostgradient/backchannel/client` is the browser-safe client: `createCatalogClient`, the `CatalogTransport` seam and `CatalogClientError`, the JSON-RPC HTTP transport (`httpJsonRpcTransport`), the subscription client (`createSubscriptionClient`) with its Server-Sent Events transport (`sseSubscriptionTransport`), and the chunk parser. Every call takes an optional `{ signal, fetch }` second argument. A subscription method returns an `AsyncIterable` of `{ type: 'event', id, data }` and one `{ type: 'replay-complete' }`, and takes `lastEventId` to resume.
- `@lostgradient/backchannel/generator` generates a typed client for any operation catalog: `createOperationClientSources(snapshot, options)` returns the files as a map from file name to source, and the caller passes its own formatter. It may import `node:` modules; the other entries may not.
- `@lostgradient/backchannel/internals` is the plumbing a host needs: the dispatch pipeline, the transport sessions and the route model. It is unstable. A name there may change or move without notice.
- `@lostgradient/backchannel/semantic-events` defines the versioned semantic observation format and producer-scoped event keys. It can be imported independently of the operator catalog, Bureau, or Operative.
- `@lostgradient/backchannel/worker-contracts` defines the versioned Worker registration, capability, heartbeat and session-record shapes that a Weft worker and a Temporal Activity host share, with strict parsers and the generation, sequence and freshness rules. It imports `zod` only. See [Worker contracts](documentation/worker-contracts.md) and the [version 1 Worker pairing fixture](src/__fixtures__/worker-pairing-v1.json).
- `@lostgradient/backchannel/testing` is test support shared with the packages that build on the layer.

## How It Works

`defineOperation` builds an operation from a Zod input and output schema. `createOperationHandler` takes a list of operations and the `host` they read, and returns a fetch handler with `upgrade` and `websocket` properties for a host that can accept a WebSocket. The handler owns authentication, access policy, fault mapping, cursor replay, CORS and the discovery documents. The host supplies what the layer does not know: a `FaultPolicy` for its own error classes and its strict-fault setting, the title and version of its documents, and an encoder if it serves MessagePack.

## Semantic events

`SemanticEventSchema` validates version 1 model, tool, approval, and artifact observations. The [version 1 fixtures](src/__fixtures__/semantic-events-v1.json) are JSON examples for independent producers and consumers. An observer can use an exact Temporal execution from the native SDK or an application-owned agent Run. Producers can validate the identity alone with `SemanticEventIdentitySchema` before constructing an event. A Temporal execution always carries connection, namespace, Workflow ID and Run ID. Session context and attempt references remain optional. An attempt that names an execution must refer to the same exact execution as its event.

The producer chooses an event ID and preserves the complete event across delivery retries. The recipient gets producer scope from authentication and uses `semanticEventKey` within that scope to detect duplicates. Reusing an event ID with different contents is a conflict. Use `compareSemanticEventOrder` within each producer scope and stream to order events by increasing sequence, with gaps allowed. Distinct events sharing a sequence in one stream are a conflict. Timestamps record when events were observed. Sequences from different streams are independent.

A provisional event describes an observation that may change. A committed event carries the final observation for downstream accounting. Use `semanticObservationKey` to associate the two phases within the same producer scope, stream, and observation kind. Give each distinct event a different event ID. Consumers should count the committed observation once and keep provisional values out of committed totals. Phase is independent of outcome. For example, a committed `started` observation records a start that happened, and a later result can carry its own observation ID.

The [outcome fixtures](src/__fixtures__/semantic-event-outcomes-v1.json) distinguish tool execution failures from policy denials, cancellation, and pauses. Approval observations keep denial and rejection distinct, and preserve cancellation on run abort, revocation on deletion, expiry, and supersession. Use `canceled` on the wire.

Version 1 carries an explicit metadata allowlist. Its validators reject extra fields, including raw prompts, tool inputs and outputs, approval text, artifact bytes, and credentials. Producers must supply opaque identifiers and scrub configured labels before validation. The contract includes no mechanism to submit raw application content. A shape change that would fail the version 1 parser needs a new version. Use explicit version negotiation before a producer sends a newer version.

## Example

This defines one operation and serves it with `createOperationHandler`. The handler is a function from `Request` to `Response`, so the example calls it directly over JSON-RPC at `/jsonrpc`; a host would pass the same function to its server.

```ts
import { createOperationHandler, defineOperation } from '@lostgradient/backchannel';
import { z } from 'zod';

const echo = defineOperation({
  name: 'probe.echo',
  mcpExposable: false,
  summary: 'Echo a message',
  destructive: false,
  inputSchema: z.object({ message: z.string() }),
  outputSchema: z.object({ message: z.string() }),
  access: { kind: 'public' },
  transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
  unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
  invoke: async ({ input }) => ({ message: input.message }),
});

const handler = createOperationHandler({ operations: [echo], host: {} });

const response = await handler(
  new Request('http://localhost/jsonrpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'probe.echo',
      params: { message: 'hello' },
    }),
  }),
);
console.log(await response.json()); // { jsonrpc: '2.0', result: { message: 'hello' }, id: 1 }
```

Weft hosts its engine's operations on the layer, and Bureau serves its own through `createBureauHandler`.
