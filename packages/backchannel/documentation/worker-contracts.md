# Worker contracts

`@lostgradient/backchannel/worker-contracts` defines version 1 of the data a Worker host and a control plane exchange to register, stay alive and be replaced. A Worker host is a Weft worker or an ordinary Temporal Activity host. The entry provides data shapes, decision functions and a conditional-store interface for pairing. Hosts supply persistence, transport and APIs. It imports `zod` and sibling modules, so a browser, a Worker runtime and either engine can import it without importing an engine, an application or a Node API.

This is a wire format. Every shape is closed, so a change that adds, renames or removes a field needs a new major version.

## Messages

- `worker-registration-request`: what a Worker claims when it registers. Every field is a claim.
- `worker-registration-response`: the control plane's answer. An accepted response carries the server-assigned `registrationId`, `scope`, `generation`, heartbeat policy and capability grants. A rejected response carries one code and nothing else.
- `worker-heartbeat`: a liveness report that names a registration, a generation and a sequence. It has no scope, capability, activity or concurrency field, so it cannot claim another scope or act as a permission grant.
- `worker-heartbeat-response`: accepted with the server's `lastSeenAt`, or rejected with one code.
- `worker-session-record`: the control plane's own record of one Worker generation. Server-owned fields sit beside the Worker's `claims`, which stay advisory.

## Versions and compatibility

Every message carries `version: 1`. A parser reads `version` from an own property before it checks anything else, so a payload from another major version fails as `unsupported_version` and never as unknown keys. A missing or non-integer version fails as `invalid_version`.

Version 1 has no minor version. Because unknown keys are rejected, an additive change cannot be read by a version 1 parser, so every shape change is a new major version. A peer that wants to speak a newer version must negotiate it first and must not send it to a peer that has not agreed.

## Ownership and advisory values

| Field | Owner | Advisory |
| --- | --- | --- |
| `installationId`, `bindingId` | control plane | The Worker echoes values it was paired with. |
| `workerId` | Worker | Stable per Worker process family; the server keys on it. |
| `engine`, `runtime`, `sdkVersion`, `deployment` | Worker | Yes. Diagnostics and routing hints; never an authorization. |
| `activities` | Worker | A claim. The response's `acceptedActivities` and the record's `accepted.activities` are authoritative, and a scheduler reads only those. |
| `concurrency` | Worker | A claim. The response's `concurrency` and the record's `accepted.concurrency` are authoritative, and never exceed the claim. |
| `acceptedActivities`, `accepted.activities`, `accepted.concurrency`, `verifiedConnections`, `accepted.verifiedConnections` | control plane | No. The record rejects an accepted activity or connection the Worker did not claim, and an accepted concurrency above the claim. |
| `capabilities` | Worker | A declaration of what the Worker can do, never a grant. |
| `connections` | Worker | Opaque scoped references and safe summaries; the server verifies each reference. |
| `resumeGeneration` | Worker | An echo; the server proves or ignores it. |
| `registrationId`, `scope`, `generation`, `supersedesGeneration`, `registeredAt` | control plane | No |
| `capabilityGrants`, `grants` | control plane | No |
| `heartbeat` policy (`intervalMilliseconds`, `freshnessMilliseconds`) | control plane | No |
| `lastSeenAt`, `lastSequence`, `lifecycle` | control plane | No |
| heartbeat `sequence` | Worker | Compared, never trusted for time. |
| heartbeat `state`, `inFlight`; record `lastObserved` | Worker | Yes. Display only. |

A capability has three states, and only the last is a grant. The Worker declares it in `capabilities`. The control plane decides in `capabilityGrants`, with `granted` or `denied`. A capability with no decision has no grant. `isWorkerCapabilityGranted` returns true only for an explicit `granted`.

Connections reference a model or a harness by `{ scope, id }` and describe it with a `label` and an `availability`. They carry no address, command, credential, account identifier or environment.

## Mapping from Weft and Temporal

| Contract field | Weft source | Temporal Activity host source |
| --- | --- | --- |
| `workerId` | `register.workerId` | An opaque identifier the host chooses. Not the SDK default `pid@host`, which names a machine. |
| `engine.protocolVersion` | `register.protocolVersion` | Not applicable. |
| `engine.manifestDigest` | `registerAck.acceptedManifestDigest` shape (`sha256:` and 64 hex digits) | Not applicable. |
| `engine.namespace`, `taskQueue` | The queue comes from the worker-stream URL, so the server assigns it. | Worker options `namespace` and `taskQueue`. |
| `runtime`, `sdkVersion` | `manifest.runtime`, `manifest.sdkVersion`. A browser or edge worker sends `runtime.version: ""`, which the contract allows for that one field. | Process runtime and SDK package version. |
| `deployment.name`, `buildId` | `manifest.deployment.name`, `manifest.deployment.buildId` | Service name and the Worker build identifier. |
| `deployment.artifactDigest` | `manifest.deployment.artifactDigest` | Optional build digest. |
| `activities` | Derived from `manifest.workflows[*].activities` keys. | Registered activity type names. |
| `concurrency` | `register.concurrency`; the server clamps to 1 to 1000. | Maximum concurrent activity task executions. |
| `capabilities` | Not `manifest.capabilities`, which is open-ended JSON. The contract uses a closed vocabulary. | Closed vocabulary. |
| `resumeGeneration` | `register.resumeSessionGeneration` | Not applicable. |
| `generation` | `registerAck.sessionGeneration`, but see below. | Assigned by the control plane. |

Where the contract differs from Weft today, an adapter bridges the gap, not the contract:

- Weft's `sessionGeneration` restarts at 1 once a session is fully removed, so it is not a lifetime counter. The contract's generation never decreases within an installation, so the control plane keeps a high-water mark.
- Weft's `heartbeat` carries only `workerId` and has no sequence. A Weft adapter assigns the sequence.
- Weft's `concurrency` is a claim the server clamps. The contract keeps the claim in the request and the effective value in the response.
- Weft's `startedAt`, task-level `activityHeartbeat`, task results and `manifest.workflows` contracts are not part of this contract.
- The Temporal Cloud namespace form is `name.account`. A host that does not want to reveal its account sends the name alone; the binding is the authority for the full namespace.

## Registration, generations and replacement

Supersession is per installation. An installation has one live generation at a time, and the generation counter belongs to the installation. The `workerId` is the resume key: a different `workerId` can never resume, and its registration supersedes the installation's live record just as a restart of the same Worker does.

A registration gets a generation from `planWorkerRegistration`. A Worker that echoes `resumeGeneration` equal to its live record's generation, with the same `workerId`, resumes: the generation and the sequence continue. Any other registration takes `highWaterGeneration + 1`, reports `supersedesGeneration` when it replaces a live record, and starts its sequence at zero. The control plane then marks the old record `superseded` with `supersedeWorkerSession`. A generation is never reused, even after the old record is removed.

## Heartbeats and stale sequences

`applyWorkerHeartbeat` checks, in order:

- `wrong_registration`: the heartbeat names another registration.
- `stale_generation`: the generation is lower than the record's. A control plane that looks a record up by installation and Worker, not by registration, lands here for a replaced Worker. One that looks up the old registration reaches `not_active` instead.
- `unknown_generation`: the generation is higher than the record's. The Worker must register first.
- `not_active`: the record is `superseded` or `removed`. A `draining` record still accepts heartbeats.
- `stale_sequence`: the sequence is not greater than `lastSequence`. A replay or reordered delivery lands here. Gaps are allowed, because a lost heartbeat is normal.

An accepted heartbeat changes only `lastSequence`, `lastSeenAt` and `lastObserved`. `lastSeenAt` comes from the control plane's clock and never moves backwards. The Worker's `state` and `inFlight` never change a scope, a claim or a grant.

## Freshness and unavailability

`evaluateWorkerFreshness` measures age from the server's `lastSeenAt`. Within one `freshnessMilliseconds` the Worker is `fresh`. Within three it is `stale`, which a scheduler should treat as unproven. Beyond that, or once the record is `superseded` or `removed`, it is `unavailable`.

## Strict parsing

Each `parseWorker*` function returns `{ ok: true, value }` or `{ ok: false, issues }`. An issue is a closed code and a path of schema-defined keys. It never contains an input value or an input key.

- Input is copied from own enumerable data properties first. Inherited fields, accessors, symbols, class instances, array extras, deep or oversized input and non-finite numbers are refused as `unsafe_shape`.
- Unknown keys, duplicates inside arrays, out-of-range numbers, over-long strings and over-long arrays are refused.
- A parsed object cannot show a repeated key, because `JSON.parse` keeps the last one. To refuse a repeated key at any depth, parse the raw text with the `parseWorker*Text` entries (`parseWorkerRegistrationRequestText` and its siblings). They return `duplicate_key` or `malformed_json` and then apply the same validation. Text longer than 262,144 characters is `malformed_json`.
- Strings that look like a credential (a known token prefix, a `Bearer` header, a JWT, a long opaque run or a URL) are refused as `secret_shaped`. Strings that look like a local path are refused as `local_path`. Activity names are names, never command lines: letters, digits, `_` and `-` in segments joined by single `.`, `:` or `/` (for example `payments:charge`), at most 128 characters.

## Examples

The examples below are the canonical fixtures, checked by a test. They hold no token, prompt, local path, provider account identifier or executable.

### Weft registration request

```json
{
  "version": 1,
  "kind": "worker-registration-request",
  "installationId": "installation-1",
  "bindingId": "binding-1",
  "workerId": "worker-weft-1",
  "engine": {
    "kind": "weft",
    "protocolVersion": 8,
    "manifestDigest": "sha256:41d0e2c3a1b2d3e4f5061728394a5b6c7d8e9f00112233445566778899aabbcc"
  },
  "runtime": { "name": "bun", "version": "1.3.14" },
  "sdkVersion": "0.18.0",
  "deployment": { "name": "payments", "buildId": "2026-05-12.1" },
  "activities": ["sendEmail", "chargeCard"],
  "concurrency": 10,
  "capabilities": ["cancellation", "model-access"],
  "connections": [
    {
      "kind": "model",
      "reference": { "scope": "scope-main", "id": "model-connection-1" },
      "summary": { "label": "Primary model", "availability": "available" }
    },
    {
      "kind": "harness",
      "reference": { "scope": "scope-main", "id": "harness-connection-1" },
      "summary": { "label": "Review harness", "availability": "unknown" }
    }
  ]
}
```

### Temporal registration request

```json
{
  "version": 1,
  "kind": "worker-registration-request",
  "installationId": "installation-1",
  "bindingId": "binding-1",
  "workerId": "worker-temporal-1",
  "engine": { "kind": "temporal", "namespace": "payments", "taskQueue": "activities" },
  "runtime": { "name": "node", "version": "24.1.0" },
  "sdkVersion": "1.13.0",
  "deployment": { "name": "payments", "buildId": "2026-05-12.1" },
  "activities": ["sendEmail"],
  "concurrency": 4,
  "capabilities": ["graceful-drain"],
  "connections": []
}
```

### Accepted registration response

The control plane granted `model-access`, decided nothing about `cancellation` (so it is not granted), clamped concurrency from 10 to 8 and accepted one of two activities.

```json
{
  "version": 1,
  "kind": "worker-registration-response",
  "outcome": "accepted",
  "registrationId": "registration-1",
  "scope": "scope-main",
  "generation": 3,
  "supersedesGeneration": 2,
  "acceptedActivities": ["sendEmail"],
  "concurrency": 8,
  "verifiedConnections": [{ "scope": "scope-main", "id": "model-connection-1" }],
  "capabilityGrants": [{ "capability": "model-access", "decision": "granted" }],
  "heartbeat": { "intervalMilliseconds": 10000, "freshnessMilliseconds": 30000 },
  "registeredAt": 1778608949187
}
```

### Heartbeat

```json
{
  "version": 1,
  "kind": "worker-heartbeat",
  "registrationId": "registration-1",
  "generation": 3,
  "sequence": 5,
  "state": "ready",
  "inFlight": 2
}
```

## Pairing, rotation and revocation

Pairing messages carry the contract version, canonical control-plane origin, scope UUID and installation UUID. An attempt has its own UUID and expires five minutes after it starts, using the host's clock. The attempt UUID is a public handle. The host supplies the private confirmation exchange and verifies machine proof of possession separately. Bind those proofs to the exact attempt, owner, scope, installation and origin before producing `WorkerPairingAuthority`. Authority always comes from the host's current membership and authentication checks.

| Command | From | To | Required authority |
| --- | --- | --- | --- |
| Start | No record, expired attempt, or revoked binding | Pending | Machine proof for a fresh attempt and the previous generation |
| Confirm | Pending | Confirmed | Current owner and confirmation for the exact attempt |
| Claim | Confirmed | Active | Initiating machine proof for that attempt |
| Rotate | Active | Active at the next generation | Current machine plus proof for a fresh replacement key |
| Revoke | Pending, confirmed, or active | Revoked | Current owner |

Use UUIDs assigned by the host for scope, installation, owner and credential handles. Keep proof, confirmation codes and machine credential material in the authenticated exchange. The status schema can be shown to the authenticated caller and contains neither owner nor credential identity. A revoked binding preserves its high-water generation. New pairing needs a fresh credential and approval. The host must keep credential handles unique and must never reactivate a retired key.

An adapter can use the Credentials service to verify the dedicated machine identity, then compare the verified key with the current binding and generation using `authorizeWorkerPairing`. On an authenticated management request, obtain current standing and the binding in a transaction, call `decideWorkerPairing`, and persist the decision and associated registration or credential change before committing. For stores using conditional writes, `applyWorkerPairing` passes the read revision and optional exclusive expiry to the commit callback. That callback rechecks current authority, revision and expiry atomically with the write. Use current primary reads. A package-level success is returned only after the callback confirms the write.

The host should collapse refusals for untrusted callers to a generic status to prevent attempt enumeration. The portable layer uses `invalid` for invalid metadata, `denied` for mismatched authority, `expired` for deadline, `state` for incorrect phase, `generation` for a stale or exhausted generation, `conflict` for a failed conditional commit, and `unavailable` when the result of storage is unknown. After a lost response, the same machine can use `observeWorkerPairing` with freshly verified proof to read the committed phase. An active reply references the existing binding. It does not issue another credential. If the binding is pending or the proof cannot be recovered, follow the host's expiry and re-enrollment flow.
