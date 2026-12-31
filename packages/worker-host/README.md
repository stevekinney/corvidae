# Worker Host

The host side of one personal Worker installation. It enrolls the installation with one control plane against the [version 1 pairing contract](../backchannel/README.md), keeps that binding across restarts and fences replaced sessions. It is a library: it has no cloud routes, prompts or provider token storage.

## Workspace usage

Declare `"@lostgradient/worker-host": "workspace:*"` in the consuming workspace's dependencies. The private package exports TypeScript source.

Only [`@lostgradient/worker-host/weft`](#running-over-weft) needs `@lostgradient/weft`, an optional peer.

## Ports

`createWorkerBinding(configuration, ports)` takes an exact `origin` and a `scopeId`, and these injected parts:

| Port | What it must do |
| --- | --- |
| `storage` | A Storage adapter with `conditionalBatch`, durable across restarts. |
| `secrets` | `put`, `get` and `delete` by opaque reference. Deleting a missing entry succeeds. |
| `controller` | Transport, proof of possession and owner authentication for revocation. |
| `createCredential` | A new key handle (a UUID) and its secret. |
| `now` | Epoch milliseconds. |

## Operations

- `enroll({ confirm })` enrolls or resumes. Nothing is claimed until `confirm` answers `true` for the principal the controller reports.
- `open()` revalidates with the controller and returns a session. A newer session supersedes every older one. It answers `conflict` while a `rotate()` or `unpair()` of the same host is running or started during the call.
- A host closes its session as soon as it reads or commits a record that replaces it, or hears from the controller that the binding is revoked, superseded or another principal's.
- `session.currentAuthority()` answers at once, in the shape of an engine adapter's `currentAuthority` callback. It refuses at the grant's expiry instant, after local supersession, and once the last successful `session.revalidate()` is a full window old (one minute by default). A replacement made by another process is seen at the next revalidation, so the window bounds it.
- `rotate()` replaces the machine key and generation. A retry sends the same replacement key.
- `unpair()` removes the binding and local secrets, and reports whether the controller confirmed revocation. It revokes only a generation an admitted binding reached or the controller shows as this host's key.
- `status()` reports the binding without key handles or secret references.
- `recordCall(conditions, operations)` writes a model call's record with the home's next [position](#the-position) in one batch, presents that position and answers `ok` once the controller has accepted it. Calls are presented one at a time.
- `open()` and `recordCall()` answer `old_copy` when the controller refuses the position: this storage is an older copy of a home that has run since. The session closes, and only pairing again helps. A position record that is damaged answers `invalid_record`, and a newer one `unsupported_version`.
- `check()` asks the controller once whether an active binding still stands, and writes nothing: a reported revocation is not recorded, and discarded secrets and an unfinished rotation are left. It answers `current`, `expired`, `revoked` (only at the recorded generation), `replaced`, `owner_changed`, `not_recognized`, `old_copy`, `unreachable` or `inconclusive`. For a binding the controller calls current it also asks about the stored [position](#the-position), and asks again, three times at most, while a running Worker moves it. A binding that is not active, is rotating or has lost its secret is refused and nothing is sent.

Every operation returns a closed code and is safe to call again. Replacing the control plane or principal needs `unpair()` and then a new, approved enrollment.

## Running the Worker

`createWorkerHost(configuration, ports)` runs one enrolled Worker over the binding above, an engine's [`WorkerEngineAdapter`](../backchannel/documentation/worker-contracts.md), a `WorkerControlLink` that carries registration and heartbeats, and injected timers. It persists nothing and keeps no task ledger.

- `start()` opens one session, registers the Activities the adapter hosts that `configuration.activities` also permits, and takes work once a heartbeat is accepted. A stopped host never starts again, so a restart asks for new authority.
- `deliver(request, attempt)` checks the request, holds one of at most `slots` slots, asks the adapter to admit it, reads authority again and then calls `start`. The promise `start` returns is the attempt: the slot is held until it settles. A repeat delivery of a live attempt returns the same result.
- `cancel(operationId)` stops an admission before it runs, or aborts a running Activity's signal.
- `drain(milliseconds)` refuses new and pending work, lets running Activities and the adapter's `drain` finish, and at the deadline aborts the rest. It resolves with `adapter: 'drained'`, `'failed'` or `'unfinished'`. `stop()` aborts at once and waits for nothing.
- `status()` reports the state (`connecting`, `registered`, `admitting`, `draining`, `stopped`) with health and readiness kept apart.

A delivery ends `refused`, `cancelled`, `completed`, `failed` or `unknown`. `unknown` means the Activity was invoked and then aborted or abandoned, so it may have taken effect. Revocation, a replaced session or registration, a refused registration and an expired grant stop the host. A lost link or heartbeat does not: it reconnects with a doubling delay up to a bound, which an accepted heartbeat resets, and running Activities keep their slots. The host calls the adapter's `drain` once, as its stop.

Known limits:

- A registration the control plane applies only after the host has retried supersedes the retry's, so the host fences itself and stops.
- A `not_active` heartbeat answer covers a removed registration as well as a replaced one. The contract cannot tell them apart, so the host stops for both.
- Only one `binding.open()` runs at a time, so an open that never settles leaves the host `connecting` until it is stopped.

Each heartbeat also revalidates the session, so `maximumHeartbeatMilliseconds` (30 seconds by default) caps the gap however long an interval the control plane assigns. Keep it below the binding's `revalidationWindowMilliseconds`.

## Model connections

`createWorkerConnectionActivities(ports)` decides whether this machine makes one provider request for the controller, over the shared connection registry and [host eligibility](../host-eligibility). The Activities are code the host passes in, listed once: no name or path that arrives later becomes one. An engine adapter's `start` passes its own context to `run(request, input, context)`.

The request (`version: 1`) claims an Activity, owner (`principal`, `scope`), `enrollmentGeneration`, opaque `connection` reference, `billing` source, `model` and `tools`. `enrollmentGeneration` is the pairing generation, not the registration `generation` of the Worker contracts. The machine checks each against its enrollment and its user's approval (`grants()`), so a request grants nothing.

An approval names the pairing it was made under (the control plane's `origin` and `scope`, and the `principal`) and admits nothing under any other. An origin is compared exactly, in the canonical form the pairing contract accepts, and a grant or enrollment with a part missing or malformed matches nothing. The approval counts again if the machine is paired back with the same control plane, workspace and person, because the user approved it for them and has not withdrawn it; the request must still name the new enrollment generation. A host that means unpairing to end approvals removes them. An approval also pins a connection revision, so pin only a revision the host keeps across restarts, never one from a counter that restarts.

A connection whose authentication mode is `none` runs without a credential. Any other connection with no credential answers `reauthentication` before the provider is asked. An Activity's `send` must start its request at once, because a withdrawal while it waits is not seen. It also gets the `admission` and `request` it was admitted by, for a provider client that dispatches through an admission itself. `enrollment()`, `grants()`, an Activity's `available()` and `context.currentAuthority()` answer at once. They are read again after the last admission, and the credential goes to `send` in the same turn. The connection record and billing selection are read asynchronously by the shared eligibility, whose last read compares the revision and selection, so a host must raise a connection's revision with every change to it.

`run` never throws, retries or uses another connection. It answers `completed`, `denied`, `disconnected`, `reauthentication`, `quota` or `ambiguous`, and `dispatched` says whether the provider may have the request. A sent request is never `denied`. A failure the provider answered, or a lost answer, spends every billing selection that existed, so the person selects again before the next call; a host whose eligibility names `spendingFailures` keeps the selection after any other failure. A revocation that lands after the send does not change what the provider did: the answer is still reported.

### One call for each operation

This machine makes a model call at most once for each step of a workflow, whichever attempt asks (Weft's `operationId` names the workflow, the step and the attempt), even if it restarts, loses its connection or another installation takes the task. This is not exactly once: see [the limits](#model-call-limits). It keeps one local record per call, written before the send, through the `calls` port:

| Port | What it must do |
| --- | --- |
| `storage` | The binding's adapter: it survives process death and has `conditionalBatch`. |
| `record(conditions, operations)` | The binding's `recordCall`. The call is sent only after it answers `ok`. |
| `identity(operationId)` | The agent Run or execution the operation belongs to, which a Weft task does not say. |
| `publish(event)` | Accepts the one `SemanticEventV2` model event of a call. Resolving means it is kept. |

`run`'s request carries the `operationId` and the `installationId` the controller addressed. Make one instance of the connection Activities per process. A record is live while its `run` is unsettled in that instance. Before a process closes the storage it waits for `settled()`: every run has ended and every event is published and marked.

- `identity` is asked and a `sending` record durably written before `send`. If `identity` throws, the event schema refuses the `started` event built from its answer and the request (a model name over 128 characters, for example), or the write throws, there is no call and the result has `dispatched: false`. A refusal, cancellation or revocation during or after the write, before `send`, gives no call and removes the record. Nothing is awaited between the last authority check and `send`.
- A redelivery or restart that finds a `sending` record that is not live makes no call and answers `ambiguous`.
- A redelivery of an answered call makes no call. A recorded `reauthentication`, `quota` or `ambiguous` is returned as recorded. `completed` returns the output while the instance still holds it (the newest 64, in memory only), and otherwise `ambiguous`.
- A record that cannot be read, decoded or matched to the claim's principal and scope gives no call and `ambiguous`. A newer version is never overwritten.
- Of concurrent `run` calls for one operation, one calls. The others join the live run of the same instance, or answer `ambiguous`, and remove nothing.
- Output that is rejected (it fails the Activity's schema or carries the credential) is recorded `completed`, published `succeeded` with its reported usage, answered as `ambiguous` and never held.

An `ambiguous` answer is a completed Activity value, `{ status: 'ambiguous', dispatched: true }`, so no automatic retry pays again.

`send` must make one provider request, so an SDK client needs `maxRetries: 0`. It may call `call.report({ usage, reference })` with the token counts the provider reported and its request reference. Both survive a later abort and appear in the event. A part the event schema refuses, such as a reference with a run of 40 or more letters and digits, is left out and the event kept. So is a reference that carries the credential. Without a report, usage is `unknown`, never zero or estimated.

### The model-call event

Each call that reached `send` publishes one model event once `send` settles, even if `ambiguous` was returned first. A call that was not sent publishes nothing.

| Recorded status                                  | `outcome`   | `observedAt`                |
| ------------------------------------------------ | ----------- | --------------------------- |
| `completed`, rejected output included            | `succeeded` | When `send` settled         |
| `reauthentication` or `quota`                    | `failed`    | When `send` settled         |
| `ambiguous`, or `sending` left by a dead process | `started`   | When the record was written |

`phase` is `committed`, `observationId` is the operation, `streamId` is `worker-model:<operationId>`, `sequence` is `1` and `eventId` is derived from them. `senderClaim` says `runtime: 'local'`, a `host` boundary and this installation as the `worker`. `provider` is the connection's in the shared registry, or `unknown`. `charge` is never set, because this machine has no authoritative amount. A sink that throws changes neither the result nor the number of calls. If the `answered` write fails, nothing is published then. After a process's first registration, `publishUnpublished()` publishes, as they read, the unpublished records that process did not write, with the same `eventId` and content as any earlier attempt. It cannot tell a dead process's record from one another process is still sending, so a second process started mid-call publishes that call as `started`. The sender then records the outcome and usage and publishes nothing more. If that call is refused before the send, the published record stays, so the operation answers `ambiguous` and is never sent. If the call ends while the second process is still publishing, the sink can get both events under one `eventId`.

### Model-call limits

- This is not exactly once. It stops this Worker from repeating a call for one step of one workflow.
- A process that dies before `send` settles loses any usage already reported, so its event says `unknown`.
- A new step is a new call: a person running the workflow again under a new ID, or a loop that reaches the Activity again. A workflow retry is a new `operationId` of the same step: it runs only when no earlier attempt may have been sent, and is otherwise `ambiguous`, even when the earlier attempt's own answer was `quota` or `completed`.
- Nothing prunes the records. An answered one takes about 750 bytes before the adapter's own overhead, so 100,000 calls take about 75 MB.
- Weft's `Task cancelled` (a server shutdown longer than `disconnectTimeoutMs`) is still the client's own report. A retry of it sends nothing here and answers `ambiguous`, so a policy that lists it only saves the attempt.
- `attempt` also rises when a held or waiting task is requeued, so another installation can answer `ambiguous` for a call that was never sent.
- A machine that sends, dies and never returns leaves the task `queued`, and nobody is told.
- Restoring the Worker's storage from an older copy loses marks. The [position](#the-position) lets the controller refuse such a copy, but not one restored together with the controller from one backup, nor one that opens before the healthy storage does after a pairing or a restore of the controller alone. When the records share the binding's storage, losing it loses the enrollment too, so the claim no longer matches.
- A workflow ID reused after a purge repeats its steps, so it reads as a redelivery or a retry and is answered without a call.
- Records grow without bound.
- A storage adapter that survives process death need not survive power loss: the Bun SQLite adapter's default journal settings can lose its newest writes then.
- A sink that never settles holds back the other records of the same `publishUnpublished()`.

`summaries()` lists the approved connections this machine would call now, without reading a credential. It applies the same approval and Activity judgment as `run`, after its last read. It names connections from the shared registry, which holds plan and API-key connections only, so a connection with no credential is not listed.

## Running over Weft

`@lostgradient/worker-host/weft` is the engine adapter and the control link over Weft's two task clients, so a remote `ctx.run()` reaches an Activity on this machine. `@lostgradient/weft` is an optional peer: the package entry never imports it.

```ts
const worker = createWeftWorker({
  transport: 'websocket', // or 'long-poll'
  client: { serverUrl, queue, headers, deploymentName, buildId },
  host: { slots, activities },
  activities: { 'reports.render': (input, context) => render(input, context.signal) },
  connections: { activities: connectionActivities, grants },
  enrollment,
  registration: { installationId, bindingId, workerId },
  onRegistrationFailed: (message) => console.warn(message),
  timers,
});
const host = createWorkerHost(
  { slots, activities },
  { binding, adapter: worker.adapter, link: worker.link, timers },
);
worker.attach(host);
host.start();
```

Make one adapter per host, and attach before `start()`. An Activity is named `workflowType.activityName`, and only those both installed and permitted are advertised. It runs with the host's context, so its signal and authority follow this machine's cancellation, drain and revocation. It does not receive Weft's activity context.

Both clients behave the same except here:

|  | `websocket` | `long-poll` |
| --- | --- | --- |
| A queue is named | in the URL | in the registration body |
| A dropped connection | is seen at the next heartbeat, which reconnects the same client | is retried by the client itself |
| A held task returns | after the server's reconnect grace | when its lease expires |
| A cancellation arrives | at once | with the next activity heartbeat |
| `headers` | needs a runtime whose `WebSocket` accepts them | works anywhere `fetch` does |

The registration answer is composed here once Weft acknowledges: the enrolled scope, the pairing generation as the registration generation, the advertised Activities, the approved connections (at most 32) and no capability grant. Set the host's `maximumHeartbeatMilliseconds` low to notice a dropped WebSocket inside the server's reconnect grace.

### The claim header

Every task carries `x-corvidae-worker-request`, strict JSON of at most 4,096 bytes, which this machine checks and never trusts: `version` (`1`), `principal`, `scope`, `installationId`, `expectedGeneration` (the pairing generation), and optionally `connection` (`{ reference: { scope, id }, revision }`) and `billingIntent`. The task itself supplies the operation and Activity. A connection Activity needs `connection` and a `billingIntent` of `api-key`, `plan`, `platform` or `none`, and takes `{ model, tools, input }` as its input. The claim's connection revision is not compared with the approval's, which counts something else. The header is kept in Weft's task ledger, so its shape is a wire format. The bound is Weft's, which records no longer header value: a larger one is never dispatched, and its workflow stays `running` with no failure. Weft records a registration rejection only for a `register` message it refuses; a missing, wrong or under-scoped key is refused at the upgrade and recorded nowhere.

Weft holds one `deploymentName` and `buildId` to one set of Activities and refuses a registration that differs, so give a new `buildId` when the installed or permitted Activities change.

### Outcomes

A task this host must not take but a later one may gets no result: the client renews its lease until it closes, then the server requeues the same operation. That covers a task offered during a drain or after a stop. A task delivered before the host is ready, or with no free slot, waits and is offered again. An invoked task is never held. Every failure is one of the fixed messages in `WEFT_WORKER_FAILURE_MESSAGES`; an Activity's own message stays on this machine. An Activity still running at the drain deadline or at revocation fails as `unknown_outcome`, except a model call that may have called `send`, which completes as `ambiguous`: one this process sent, or one with a record another process wrote. A connection check that refuses inside the call completes, with the `WorkerConnectionResult` as the value, but a cancellation or deadline that cuts a call short is never a completed result. A result Weft cannot carry, such as `undefined` or a `Date`, fails as `invalid_result`. If a WebSocket client gives up on an Activity it has invoked, as at a server shutdown longer than `disconnectTimeoutMs`, the task fails with Weft's own `Task cancelled`, which is in the list: the Activity may or may not have taken effect. An Activity that ignores its signal reports when it finishes; if the server redelivers the operation to the same process first, that delivery fails as `unknown_outcome` without calling it again, or completes as `ambiguous` for a model call that has a record.

A refusal of a model call that has a record is never reported: the delivery gets the recorded outcome instead. A model call delivered at `attempt` above 1 to an installation its claim does not name completes as `ambiguous` without a call, whatever the host would refuse it for, another person's or another scope's included, and also when that delivery arrives while an earlier attempt is still waiting there. At `attempt` 1 the host's refusal stands.

A drain waits for running results and their acknowledgements, then closes the client. It reconnects that client if the connection drops meanwhile, waiting longer after each refusal, up to about a second, until the drain deadline. Once the host has stopped, at that deadline, by `stop()` or by a revocation, the drain waits for nothing from the server, because a connection that went silent looks the same as a good one: it sends what it has and closes. A result the server did not get is lost, and the server delivers the operation again, which for a model call ends as `ambiguous`. A held task delays a long-polling close by the client's `disconnectTimeoutMs`, 30 seconds by default, unless the host stops first.

Closing a WebSocket whose other end is silent keeps a Bun process alive for about half a minute, so a process that has to end exits by itself after the drain.

### Limits

- Execution is at least once. A Worker that loses its connection for longer than the server's reconnect grace (2 seconds by default) can have its task requeued, and a process exit loses buffered results, along with the memory of which operations it gave up on. A model call is not repeated by this Worker: see [one call for each operation](#one-call-for-each-operation).
- Held tasks use up attempts when the engine configures a ledger retry policy, and are exhausted like any other expired lease.
- The adapter cannot stop a workflow's `retry` from re-dispatching a failure, `unknown_outcome` and `Task cancelled` included. Each new attempt passes the local checks again, but a caller who must not repeat a provider call lists `WEFT_WORKER_FAILURE_MESSAGES` in `nonRetryableErrors`.
- Any key with `workers:write` can register any queue, so a queue name never authorizes anything.
- No registration control plane exists, so server-side scope and capability grants are not checked. Revocation is still heard through the binding's revalidation.
- Weft's clients have no registration timeout; the host's `acknowledgementTimeoutMilliseconds` bounds it.
- `headers` on `RemoteWorker` needs a runtime whose `WebSocket` accepts them.
- An approval added after registration is refused until the host registers again. A withdrawn approval is refused at once by `run`.

## The stored record

One record, under `worker-host:enrollment`, is a persisted format with `version: 1`. It holds no secret, only opaque references. A record from a newer version, or one that is not the canonical encoding, is refused by every operation and never overwritten. Every write is conditional on the exact bytes that were read, and a reference is written before its secret, so an interrupted operation leaves its secret named. A writer whose put or following write fails deletes the secret unless the record still names it. A reference leaves the record only in a later operation than the one that discarded it; if another host sweeps a reference while its put is still running and that writer then stops before it can clean up, the secret is left unnamed.

A model call has its own record, under `worker-host:model-call:<operationId>`, also a persisted format with `version: 1`, canonically encoded. It holds `operationId`, `activity`, `principal`, `scope`, `installationId`, the connection reference, `provider`, `model`, `billing`, `purpose`, the event identity, `sentAt`, `published` (set after the sink accepts the event) and `state` (`sending` or `answered`), and once answered `status` (`completed`, `reauthentication`, `quota` or `ambiguous`), `endedAt`, and any reported usage and provider reference. It never holds input, output, tool arguments, a credential or an amount. A newer version, or a value that is not the canonical encoding, is left as it is and answers `ambiguous`. Every write is conditional on the exact bytes that were read, and records are kept.

Beside it is the step's marker, under `worker-host:model-step:<step>`, where the step is Weft's `operationId` without its attempt and any other identifier is a step of its own. It is a persisted format too: `{"version":1,"operationId":"…"}`, naming the attempt that holds the step. The record and the marker are written in one conditional batch that requires both to be absent, and a call refused before its send removes both in one batch or neither. Whatever is stored under the key holds the step, so another attempt sends nothing and answers `ambiguous`.

`unpairedRevocation` holds what the last completed unpair learned (`confirmed` or `unconfirmed`), so a retry reports it. It is removed when a new binding becomes active, and when an attempt starts with another control plane, so it is never read as being about that one. A host that must keep it refuses to enroll elsewhere first.

### The position

How far a home has come is its own record, under `worker-host:position`: `{"version":1,"count":…,"marker":"…"}`, a count that rises by one with each model call and a random marker. The first `open()` makes it, and `unpair()` deletes it. The controller keeps the last position it accepted. It accepts a higher count, or the same count with the same marker, and refuses anything else. `open()` presents the stored position before it admits a session, and `recordCall` presents each new one before the call is sent. A position without an answer is presented again before the next one is made, so a process that dies or a lost answer never puts a healthy home behind. A power cut can, if the storage loses its newest writes in one.
