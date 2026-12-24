# Worker Host

The host side of one personal Worker installation. It enrolls the installation with one control plane against the [version 1 pairing contract](../backchannel/README.md), keeps that binding across restarts and fences replaced sessions. It is a library: it has no cloud routes, prompts or provider token storage.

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

A connection whose authentication mode is `none` runs without a credential. Any other connection with no credential answers `reauthentication` before the provider is asked. An Activity's `send` must start its request at once, because a withdrawal while it waits is not seen. `enrollment()`, `grants()`, an Activity's `available()` and `context.currentAuthority()` answer at once. They are read again after the last admission, and the credential goes to `send` in the same turn. The connection record and billing selection are read asynchronously by the shared eligibility, whose last read compares the revision and selection, so a host must raise a connection's revision with every change to it.

`run` never throws, retries or uses another connection. It answers `completed`, `denied`, `disconnected`, `reauthentication`, `quota` or `ambiguous`, and `dispatched` says whether the provider may have the request. A sent request is never `denied`. A failure the provider answered, or a lost answer, spends every billing selection that existed, so the person selects again before the next call. A revocation that lands after the send does not change what the provider did: the answer is still reported.

`summaries()` lists the approved connections this machine would call now, without reading a credential. It applies the same approval and Activity judgment as `run`, after its last read. It names connections from the shared registry, which holds plan and API-key connections only, so a connection with no credential is not listed.

## The stored record

One record, under `worker-host:enrollment`, is a persisted format with `version: 1`. It holds no secret, only opaque references. A record from a newer version, or one that is not the canonical encoding, is refused by every operation and never overwritten. Every write is conditional on the exact bytes that were read, and a reference is written before its secret, so an interrupted operation leaves its secret named. A writer whose put or following write fails deletes the secret unless the record still names it. A reference leaves the record only in a later operation than the one that discarded it; if another host sweeps a reference while its put is still running and that writer then stops before it can clean up, the secret is left unnamed.

`unpairedRevocation` holds what the last completed unpair learned (`confirmed` or `unconfirmed`), so a retry reports it. It is removed when a new binding becomes active, and when an attempt starts with another control plane, so it is never read as being about that one. A host that must keep it refuses to enroll elsewhere first.
