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

## The stored record

One record, under `worker-host:enrollment`, is a persisted format with `version: 1`. It holds no secret, only opaque references. A record from a newer version, or one that is not the canonical encoding, is refused by every operation and never overwritten. Every write is conditional on the exact bytes that were read, and a reference is written before its secret, so an interrupted operation leaves its secret named. A writer whose put or following write fails deletes the secret unless the record still names it. A reference leaves the record only in a later operation than the one that discarded it; if another host sweeps a reference while its put is still running and that writer then stops before it can clean up, the secret is left unnamed.

`unpairedRevocation` holds what the last completed unpair learned (`confirmed` or `unconfirmed`), so a retry reports it. It is removed when a new binding becomes active.
