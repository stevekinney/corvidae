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
- `@lostgradient/backchannel/semantic-events-v2` defines revision 2 of that format, the reader for both revisions, and how a producer opts in. It imports `zod` and the `semantic-events` entry only.
- `@lostgradient/backchannel/worker-contracts` defines the versioned Worker registration, capability, heartbeat and session-record shapes that a Weft worker and a Temporal Activity host share, with strict parsers and the generation, sequence and freshness rules. It imports `zod` only. See [Worker contracts](documentation/worker-contracts.md) and the [version 1 Worker pairing fixture](src/__fixtures__/worker-pairing-v1.json).
- `@lostgradient/backchannel/worker-testing` runs enrollment and dispatch conformance scenarios against a Worker host you supply, and exports sample version 1 payloads. It imports no test runner, engine or database. See [Conformance](documentation/worker-contracts.md#conformance).
- `@lostgradient/backchannel/accounting` is one pure function that decides a budget reservation transition for any ledger. It imports `zod` and its sibling modules only. See [Reservation accounting](#reservation-accounting).
- `@lostgradient/backchannel/accounting-testing` holds the public conformance vectors of the accounting entry and a helper that replays them. It imports no test runner.
- `@lostgradient/backchannel/testing` is test support shared with the packages that build on the layer.

## How It Works

`defineOperation` builds an operation from a Zod input and output schema. `createOperationHandler` takes a list of operations and the `host` they read, and returns a fetch handler with `upgrade` and `websocket` properties for a host that can accept a WebSocket. The handler owns authentication, access policy, fault mapping, cursor replay, CORS and the discovery documents. The host supplies what the layer does not know: a `FaultPolicy` for its own error classes and its strict-fault setting, the title and version of its documents, and an encoder if it serves MessagePack.

## Reservation accounting

`applyReservationTransition` takes the prior state and one command and returns the next state with the signed change of the held and debited totals, or a refusal. It reads no clock, storage, network or credential and changes no argument. A consumer stores what an `applied` result returns:

```ts
import {
  applyReservationTransition,
  type AccountingBalance,
  type AccountingCommand,
  type AccountingEvidence,
  type AccountingReceipt,
  type AccountingReservation,
} from '@lostgradient/backchannel/accounting';

type Stored = {
  balance: AccountingBalance;
  reservation: AccountingReservation | null;
  priorReceipt: AccountingReceipt | null;
};

export function decide(stored: Stored, command: AccountingCommand, evidence: AccountingEvidence) {
  const result = applyReservationTransition(
    {
      policy: 'terminal-release',
      limit: '1000000',
      unit: { kind: 'tokens' },
      ...stored,
      command,
    },
    evidence,
  );
  // Commit `balance`, `reservation` and `receipt` in one conditional write; otherwise write nothing.
  return result;
}
```

The caller keeps every duty the function cannot do:

- Authenticate the request, and judge its receipt or override. The second argument is the caller's own verdict, `verified-by-authority` or `claimed-by-request`; it is never read from the request. `verified-by-authority` must mean the receipt attests this reservation, this unit and this exact amount, not only that its reference is genuine: a host that authenticates the reference alone can accept a request's `debit: "0"`, which returns the hold and charges nothing. A no-charge receipt must also rule out a later dispatch.
- Compare the returned `balance` with the limit after a settlement. A charge is never refused for passing the limit, and `reservationOverrun` measures only the reservation's own amount: with a limit of 100, releasing a reservation, holding 100 for another and then charging the first one 10 late leaves 110 and no overrun.
- Scope the reservation and balance to the right tenant and budget, and keep reservation identifiers unique. Pass the reservation found by the command's reservation or request identifier.
- Store each `receipt` under its (`requestId`, `transitionId`) and pass the one stored under the command's identity as `priorReceipt`, not the latest one. Without it a repeat is refused, never charged again.
- Commit the new balance, reservation and receipt atomically, conditional on what was read, and retry from a fresh read.

A command is `reserve`, `mark-uncertain`, `settle` or `release`. Its whole content is the identity of its transition; for a reservation, put whatever else identifies the request in `binding`. A property set to `undefined` is the same as an absent one, while an absent and an empty `binding`, or composed and decomposed Unicode, are different content and conflict. Every amount is a decimal string with no sign, padding, fraction or exponent. A missing usage is not zero usage: `settle` requires `debit`.

The size limits are:

| Value | Limit |
| --- | --- |
| Identifiers and references, including `binding` keys and values and an override's `actor`, `reason` and `evidenceRef` | 1,024 UTF-16 code units |
| Amounts, limits and held plus debited totals | 38 digits |
| Currency `scale` | 38 |
| `binding` entries | 16 |
| `expectedRevision` and a reservation's `revision` | `Number.MAX_SAFE_INTEGER - 1` |

A value past one is refused as `size-limit-exceeded`. Input that is also malformed is refused as `invalid-input` or `invalid-amount` instead. A ledger that holds older rows past a limit must keep its own path for them.

The `policy` has no default. Under `terminal-release`, settled and released are final, so usage that arrives after a release is refused. `late-settlement` also lets a verified `settle` apply to a released reservation: it charges once, sets `late` and leaves the held total unchanged. `reservationOverrun` is how far a charge passes the reservation's amount, including a late one.

| Command | No reservation | `reserved` | `uncertain` | `settled` | `released` |
| --- | --- | --- | --- | --- | --- |
| `reserve` | `reserved`, or `capacity` | `identity-conflict` | `identity-conflict` | `identity-conflict` | `identity-conflict` |
| `mark-uncertain` | `unknown-reservation` | `uncertain` | `invalid-state` | `invalid-state` | `invalid-state` |
| `settle`, `terminal-release` | `unknown-reservation` | `settled` | `settled` | `invalid-state` | `invalid-state` |
| `settle`, `late-settlement` | `unknown-reservation` | `settled` | `settled` | `invalid-state` | `settled`, late |
| `release` | `unknown-reservation` | `released` | `released` | `invalid-state` | `invalid-state` |

A repeat of a stored transition identity with the same content is `replayed`: the original decision with no change, even though the revision has moved on. Different content under that identity is `identity-conflict`. Otherwise a wrong `expectedRevision` is `stale-revision`, judged before the state. `settle` and `release` without verified evidence are `unverified-evidence`, and an override without it is `override-not-authorized`. The other refusals are `invalid-input`, `invalid-amount`, `size-limit-exceeded`, `unit-mismatch` and `inconsistent-state`, the last when the held total is smaller than the reservation's own hold.

Expiry, billing periods, budget hierarchies, caps on reservations in flight and usage without a reservation belong to the host. The public vectors are [the shared budget vectors](src/__fixtures__/budget-transition-vectors-v1.json) and [the late settlement and malformed input vectors](src/__fixtures__/accounting-extension-vectors-v1.json). `accounting-testing` exports both with `replayAccountingVector` and `expectedAccountingSteps`.

## Live feed over hibernating WebSockets

A Durable Object keeps one hibernatable WebSocket for each client and is out of memory while nothing happens. The [event matrix](documentation/live-feed-matrix.md) says what a client sees, what is stored and what is sent in each failure case.

### In the object

`createSqliteReplayLog` keeps the events, and `createHibernatingLiveFeed` serves the sockets. The object hands the runtime's handlers to the feed:

| The object's | Calls |
| --- | --- |
| upgrade request | `feed.accept(request, server, { session, tags })`; answer with the client end only when it resolves `true` |
| `webSocketMessage(socket, data)` | `feed.message(socket, data)` |
| `webSocketClose` and `webSocketError` | `feed.close(socket, code, reason)` |
| write | `log.append(name, envelope)` inside `transactionSync`, then `feed.publish()` |
| sign-out | `feed.closeByTag(tag)` |

Each returns whether the socket is the feed's, so an application's own hibernating sockets in the same object are left to it. The feed tags its sockets `backchannel`, a reserved name; an application gives each socket at most nine tags of its own, none starting `backchannel:`. The one automatic response an object can register is the feed's ping, which the runtime also gives on the application's other sockets.

`accept` checks the request's `Origin` against its own host and `allowedOrigins` (a request without one is not from a page), refusing an `http:` page on the same host when the request is `https:`. Behind a proxy that ends TLS the request is `http:`, so the schemes cannot be told apart there. It then tags the socket and then asks `restoreSession`, so a session ended since the request was authenticated is still refused. `restoreSession` is asked again for every frame and every publish. Return `undefined` once a session has expired or been revoked: its commands stop running and it is sent nothing more, though frames already queued go out ahead of the close. A subscription that is denied on a later publish gets `terminated` with the fault, and the socket's others continue.

`publish` is the catch-up call. It is safe to repeat, because a socket is never sent an event twice. Nothing sends by itself after a wake: what a wake sends is the next `publish`, and the replay of a subscription made then. A handler that throws between its commit and `publish` leaves the row unsent, so an application that must not wait for its next write calls `publish` from its alarm.

### In the browser

`webSocketSubscriptionTransport({ url, fallback })` is a `SubscriptionTransport` that reconnects with doubling, fully jittered delays and resumes each subscription after the last message its caller finished with. While a socket cannot be opened it reads `fallback`, usually `sseSubscriptionTransport` over the same operations. Without one it keeps trying, even against a server that refuses it for good.

A reload means events were missed for good. Hold the events that follow it, read a snapshot together with the feed's `head`, replace the state, then apply only events above that `head`, and keep the new cursor only once all of that succeeded. A transport consumer does this in the loop body, which holds the stream while it runs. `@lostgradient/backchannel-svelte` does it for its bindings.

A subscription operation returns `log.follow(feed, options)`, so one catalog operation serves both transports and its access policy covers both. The log is not a `ReplayLiveFeedBackend`: that interface answers a missed cursor with an application envelope followed by everything retained, and it cannot say reload. Over Server-Sent Events the iterable is read as it is, and `publish` wakes it after the same wait; over a hibernating socket, which keeps no iterable, the server reads the log itself.

The log is the only source of what a socket is sent. An application appends inside `ctx.storage.transactionSync`, beside its own write, then calls `publish`. `publish` waits for `ctx.storage.sync()` and only then reads the log past each socket's position, sends, and records the new position, all in one synchronous turn. A rolled-back write leaves no row, so there is nothing to send. An asynchronous `ctx.storage.transaction` is not supported.

### Cursor

A cursor is the application's own sequence number in decimal, or `-1` for "before the first event". A feed's sequences are safe integers that only rise, may have gaps, and never restart: an application that resets its sequence uses a new feed name. Restarting under the same name, point-in-time recovery of the object included, can skip events without a reload for a client whose old cursor the new sequence has passed. Each feed has a `head`, the newest sequence appended, and `prunedThrough`, the newest sequence pruned.

| Cursor | Result |
| --- | --- |
| none | Every retained event. |
| from `prunedThrough` to `head`, both included | The events after it. |
| below `prunedThrough`, or above `head` | One reload, continuing from `head`. |
| anything else | An invalid-parameters error (HTTP 400 over Server-Sent Events). No reload. |

A snapshot of application state hands out the feed's `head` as its cursor, not a sequence the feed never received, which would be above `head` and ask for a reload.

### Messages

The socket speaks JSON-RPC 2.0. A client subscribes with the operation's name as the method and its input as the parameters, including `fromCursor` to resume, and unsubscribes with `weft.workflows.unsubscribe`. The result is `{ "subscriptionId", "cursor" }`, where `cursor` is where the replay starts: the one the client gave, or `prunedThrough` when it gave none. The server then sends these notifications:

| Method                        | Parameters                           |
| ----------------------------- | ------------------------------------ |
| `weft.events.deliver`         | `{ subscriptionId, envelope }`       |
| `weft.events.replay-complete` | `{ subscriptionId, cursor }`         |
| `weft.events.reload`          | `{ subscriptionId, cursor }`         |
| `weft.events.terminated`      | `{ subscriptionId, reason, fault? }` |

The subscription stays live after a reload, and the events after `cursor` follow it. Over Server-Sent Events a reload is the frame `id: <cursor>`, `event: backchannel:reload`, `data: {"cursor":"<cursor>"}`. An application's event `kind` may not start with `backchannel:`. Both transports give a `SubscriptionTransport` the same `{ type: 'reload', id }`. A finished replay names its cursor on both too, in the notification and in the Server-Sent Events `ping` frame, so a tab that was sent no event still resumes from the right place.

A client checks its socket by sending exactly `{"jsonrpc":"2.0","method":"backchannel.ping"}` and receives `{"jsonrpc":"2.0","method":"backchannel.pong"}`. The object registers the pair with `setWebSocketAutoResponse`, so the runtime answers while the object hibernates. A `/jsonrpc` session that does not hibernate answers the same frame the same way.

The server closes a socket with `1008` when its session may no longer be used and with `1012` when it cannot continue the socket. A client connects again and resumes from its cursor after either. When the session really has ended, authentication refuses the new connection on both transports; the client reports that error and stops.

Signing out does not end a Server-Sent Events response that is already open. It authorized its session when it opened, so it keeps receiving until it ends, which by default is up to 15 minutes later (`maxStreamDurationMs`). `closeByTag` reaches sockets only.

### Socket attachment

Hibernation discards memory, so each socket carries its own state, at most 16,384 bytes:

```json
{
  "backchannel": 1,
  "session": { "sessionId": "…" },
  "subscriptions": [{ "id": "…", "operation": "…", "input": {}, "after": 41, "caughtUp": true }]
}
```

It holds no principal, cookie or token. `session` is the application's own reference, which it turns back into a principal after every wake. It must never be the cookie value or anything else that would sign a caller in. Each subscription's `input` is stored as the client sent it. Each subscription is then dispatched again through the catalog, so its access policy and `authorize` run again. A subscription that does not fit is refused with an invalid-request error and the reason `socket attachment is full`; the socket and its other subscriptions continue. Room is reserved for `after` to grow. A socket whose attachment this version cannot read is closed with `1012`.

A socket's tags are set when it is accepted and cannot change. The runtime allows 10 tags of 256 characters each. The runtime measures the 16,384 bytes of its own serialization, not the characters of the JSON above.

### Replay table

The package owns three tables, all prefixed `backchannel_`, and `createSqliteReplayLog` creates any that are missing. It throws when a newer version of this package wrote them, so code rolled back behind a schema change stops instead of misreading them.

| Table | Columns |
| --- | --- |
| `backchannel_replay_schema` | `id` (always 1), `version` |
| `backchannel_replay_feeds` | `feed`, `head`, `pruned_through` |
| `backchannel_replay_events` | `feed`, `sequence`, `recorded_at_ms`, `envelope` (JSON); the key is `feed` and `sequence` |

The caller sets `maxRows` and `maxAgeMilliseconds`, both per feed, and both apply. Age is measured from the append by the log's clock, and an event exactly at the limit is kept. Pruning runs in `append` and before a read.

## Semantic events

`SemanticEventSchema` validates version 1 model, tool, approval, and artifact observations. The [version 1 fixtures](src/__fixtures__/semantic-events-v1.json) are JSON examples for independent producers and consumers. An observer can use an exact Temporal execution from the native SDK or an application-owned agent Run. Producers can validate the identity alone with `SemanticEventIdentitySchema` before constructing an event. A Temporal execution always carries connection, namespace, Workflow ID and Run ID. Session context and attempt references remain optional. An attempt that names an execution must refer to the same exact execution as its event.

The producer chooses an event ID and preserves the complete event across delivery retries. The recipient gets producer scope from authentication and uses `semanticEventKey` within that scope to detect duplicates. Reusing an event ID with different contents is a conflict. Use `compareSemanticEventOrder` within each producer scope and stream to order events by increasing sequence, with gaps allowed. Distinct events sharing a sequence in one stream are a conflict. Timestamps record when events were observed. Sequences from different streams are independent.

A provisional event describes an observation that may change. A committed event carries the final observation for downstream accounting. Use `semanticObservationKey` to associate the two phases within the same producer scope, stream, and observation kind. Give each distinct event a different event ID. Consumers should count the committed observation once and keep provisional values out of committed totals. Phase is independent of outcome. For example, a committed `started` observation records a start that happened, and a later result can carry its own observation ID.

The [outcome fixtures](src/__fixtures__/semantic-event-outcomes-v1.json) distinguish tool execution failures from policy denials, cancellation, and pauses. Approval observations keep denial and rejection distinct, and preserve cancellation on run abort, revocation on deletion, expiry, and supersession. Use `canceled` on the wire.

Version 1 carries an explicit metadata allowlist. Its validators reject extra fields, including raw prompts, tool inputs and outputs, approval text, artifact bytes, and credentials. Producers must supply opaque identifiers and scrub configured labels before validation. The contract includes no mechanism to submit raw application content. A shape change that would fail the version 1 parser needs a new version. Use explicit version negotiation before a producer sends a newer version.

## Semantic events revision 2

`SemanticEventV2Schema` adds metadata to model events. Tool, approval and artifact observations are those of version 1. The [revision 2 fixtures](src/__fixtures__/semantic-events-v2.json) cover each funding source with direct and harness execution.

A model observation names its funding source in `billing`: `plan` is a subscription, `api-key` is a person's own key, `platform` is platform billing and `none` is a local model. `purpose` is `model-inference` for a direct call and `agent-harness` for a harness. These are the words of the model connection descriptor. The wire records funding and location separately and accepts any pairing; which pairings a connection may use is the descriptor's rule.

- `usage` always states four counts, each `provider-reported`, `estimated` or `unknown`. Cached input tokens are part of input tokens, and reasoning tokens are part of output tokens, so neither is added to a total. A part larger than its total is refused only when both are provider-reported, so an estimate never discards a provider's count.
- `charge` is what was actually charged and `modeledRetailValue` is a modeled price. Both are decimal strings with a three-letter currency, with at most 15 integer and 12 fraction digits and no sign or exponent.
- `quota` states a remaining quantity, a unit, a window, when it was observed and optionally when it resets (`resetsAt`). `requests` and `tokens` are whole numbers, `credits` and `currency` are decimal strings, and each of those may state a `limit`. `percent` is a remaining share from `"0"` to `"100"` and has no `limit`.
- A quota `window` is `minute`, `hour`, `day`, `week`, `month`, `billing-period` or `unspecified`, or `{ "minutes": n }` for a whole number of minutes that no name covers. 1, 60, 1440 and 10080 minutes must use their names.
- An absent `charge`, `modeledRetailValue` or `quota` is unknown, never zero. A measured zero is written as `"0"`.
- `senderClaim` holds where the sender says the call ran, the boundary it says enforced policy and its Worker reference. Nothing in an event is verified. A receiver passes the gateway identity its own authentication established to `verifySemanticGatewayClaim`.

`semanticAuthoritativeTokenUsage` returns only the provider-reported counts of a committed event. Committing an estimate does not make it a fact.

A producer keeps sending version 1 until its receiver advertises the revisions it reads over their authenticated channel. Pass that list to `selectSemanticEventRevision`: it returns 1 when the argument is not a list, 2 when the list holds the number 2, otherwise 1 when it holds the number 1, and `undefined` for any other list, including `[]` and `["2"]`.

A receiver that accepts both uses `readSemanticEvent` on the decoded JSON. The revision is the `version` number that every released version 1 event already carries. A missing, malformed or unsupported `version` is refused and never read as version 1.

| Payload | `SemanticEventSchema` (version 1) | `readSemanticEvent` |
| --- | --- | --- |
| Version 1 event | accepts | revision 1 |
| Revision 2 event | refuses | revision 2 |
| Version 1 event with a new field | refuses | `invalid-event` |
| Payload labelled with the other revision | refuses | `invalid-event` |
| No `version` | refuses | `missing-revision` |
| Inherited `version` (never from JSON) | accepts | `missing-revision` |
| `"2"`, `1.5`, `0` or `null` as `version` | refuses | `malformed-revision` |
| `version: 3` | refuses | `unsupported-revision` |

A refusal from `readSemanticEvent` carries codes and schema paths only, so it is safe to log. A raw `SemanticEventV2Schema` error can name an unknown key, though never its value.

### Mixed versions and rollback

`@lostgradient/backchannel` 0.3.0 reads version 1 only and has no `semantic-events-v2` entry, so reading revision 2 takes a later release that has one. Both build the same event and call keys, and a dispatch delivered in both revisions counts as one model call. The call key holds no execution identity, so two executions that share a `streamId` must not reuse an `observationId`.

When a receiver rolls back to 0.3.0, it refuses every revision 2 event whole, as it does a version 1 event that carries a revision 2 field. The producer then:

- Reports a refused revision 2 event as unsupported delivery, keeps it unchanged, and sends it again once the receiver advertises revision 2.
- Builds events it has not yet sent in version 1. It takes `inputTokens` and `outputTokens` only from `semanticAuthoritativeTokenUsage` and reports every other field it could not carry. A version 1 count states no source, so the schema accepts an estimate written into one.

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
