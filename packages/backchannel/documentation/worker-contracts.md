# Worker contracts

`@lostgradient/backchannel/worker-contracts` defines version 1 of the data a Worker host and a control plane exchange to register, stay alive and be replaced. A Worker host is a Weft worker or an ordinary Temporal Activity host. The entry provides data shapes, decision functions, a conditional-store interface for pairing, the in-process engine adapter interface and `dispatchWorkerActivity`, which awaits only the adapter it is handed. Hosts supply persistence, transport and APIs. It imports `zod` and sibling modules, so a browser, a Worker runtime and either engine can import it without importing an engine, an application or a Node API.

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

## Eligibility and dispatch

`selectWorkerCandidate` decides which registered Worker may run an authorized Activity request. It is pure: it reads a `WorkerEligibilitySnapshot` the caller built (the caller's grant, the control plane's connection states, the candidate records with their local permission and in-flight count, and the control plane's clock) and returns a decision. It owns no queue, lease or retry. These types are in-process, not a wire format, so they add no wire field and no parser; the ownership table above is unchanged.

A request names a logical `operationId`, the exact `principal` and `scope`, the `installationId` and `expectedGeneration`, the `activity` and the `requiredCapabilities`. It may also name `runtimes`, an opaque `connection` (a `{ scope, id }` reference plus the revision the caller authorized) and an opaque `billingIntent`. Engine attempt details (`WorkerActivityAttempt`) are a separate argument, so a retry is the same request.

The selector intersects five things:

- the caller's grant: not revoked, and covers the principal, scope, activity, capabilities, connection and billing intent;
- the current registration: the server's `accepted` values and `grants`, in the same scope, installation and generation the request expects, not superseded or removed or draining, and heard from within one freshness window;
- local permission: the Worker host has it enabled;
- an eligible connection: the control plane knows it, has not revoked it, still has the revision the caller authorized, and reports it neither offline nor exhausted, and the server verified it for that Worker;
- the execution requirements: the activity is accepted, the runtime name is among the requested ones, every required capability is both declared and granted, and a slot is free.

Each Worker gets one reason, the first that applies in this order:

1. A revoked grant or one that does not cover the request, in the order principal, scope, activity, capability, billing intent and connection (a revoked grant before all of them), then a revoked connection.
2. For a record that is not the pinned registration (another scope, installation or generation, or `superseded`): any other refusal the request itself has, otherwise `changed`. Its local permission is not read, because it says nothing about the pinned registration. A `superseded` record was replaced by a newer generation, so it reads the same as when the control plane has pruned it.
3. Disabled local permission.
4. An unknown feature, then the connection: unknown, changed revision, offline, exhausted.
5. A removed or draining Worker, then a stale heartbeat.
6. The execution requirements, in the order activity, runtime, capability, verified connection and free slot.

With no candidates at all, the result is the refusal the request itself has, or `no_candidates`.

The request is read the way the contract parsers read a payload: own enumerable data properties only. One with an inherited field, an accessor, a non-enumerable property, a class instance or a field set to `undefined` is refused as `unsafe_request` by selection, re-checking and dispatch alike, before anything else.

Refusals are five separate outcomes with stable reasons. A reason is a fixed literal, never built from input, so it holds no secret:

| Outcome | Reasons |
| --- | --- |
| `revoked` | `grant_revoked`, `grant_principal_mismatch`, `grant_scope_mismatch`, `grant_activity_missing`, `grant_capability_missing`, `grant_connection_missing`, `grant_billing_missing`, `connection_revoked`, `local_permission_disabled` |
| `changed` | `scope_changed`, `installation_changed`, `generation_changed`, `connection_revision_changed`, `registration_missing` |
| `offline` | `heartbeat_stale`, `connection_offline` |
| `capacity-limited` | `no_capacity`, `connection_exhausted` |
| `unavailable` | `unsafe_request`, `unknown_feature`, `connection_unknown`, `worker_not_active`, `worker_draining`, `activity_not_accepted`, `runtime_unsupported`, `capability_unavailable`, `connection_not_verified`, `no_candidates` |

A freshness window is inclusive: a heartbeat exactly one window old is still fresh, and one millisecond later is `heartbeat_stale`. When nothing qualifies, the reported outcome is the highest of `revoked`, `unavailable`, `capacity-limited`, `offline` and then `changed`, and the lowest reason within that outcome. `changed` ranks last, so a record that is not the pinned registration never masks the state of the one that is. Among qualifying Workers the most free capacity wins, then the lowest `workerId` and `registrationId` by code unit, so input order never matters.

An offline, exhausted or revoked connection refuses every candidate. A request names at most one connection and at most one billing intent, both optional, and the grant is checked against the ones it names; the selector never substitutes another. Provider and location are not request fields: the connection reference stands for whatever provider is behind it, and the pinned scope and installation say where the work runs, so there is no other place for the selector to fall back to.

Authority is read again immediately before dispatch. `recheckWorkerCandidate` re-evaluates one selected registration against a fresh snapshot, and `dispatchWorkerActivity` calls it with its `readSnapshot` after selection. The check passes only if the same registration and generation is still present and eligible. Otherwise it returns the refusal and never invokes the adapter. A different Worker that now qualifies does not inherit the authorization; the caller selects again if it wants one. The adapter's `currentAuthority` callback is `recheckRunningWorkerCandidate`, so a long-running step can ask again. It applies the same grant, scope, generation, local permission, connection, heartbeat and requirement checks, and leaves out the two that only admit new work: the free slot, which the running attempt already holds, and draining, which lets in-flight work finish.

A queue name, a task queue, a discovery response or a Worker's `claims` can never grant authority. Each is chosen or reported by the Worker or by whatever sits in front of it, and anyone can name a queue after a grant. The selector reads authority only from the grant and the connection states, which the control plane owns, and from the record's server-owned `accepted`, `grants`, `scope`, `generation`, `lifecycle` and `lastSeenAt`. It reads `claims.runtime.name` only to match an execution requirement and `claims.capabilities` only to confirm the Worker declared what the server granted; both narrow a decision and neither widens it. It never reads `claims.engine`, so equivalent Weft and Temporal descriptors decide identically.

`WorkerEngineAdapter` is the whole surface an engine implements: `start`, `advertise`, `admit`, `heartbeat`, `cancel` and `drain`, each given an `AbortSignal` and `currentAuthority`. It has no operation to download code, run a shell command or read a file.

This stops where engine routing starts. Weft's `selectWorkerDeployment` (`packages/weft/src/worker/deployment-routing.ts`) picks a build and a Worker by deployment version, workflow revision and capacity among Workers that are already allowed to run the work. The eligibility check answers whether a Worker may; engine routing answers which of the eligible ones takes it. `selected` is only a deterministic default: an engine may dispatch any identity that `decisions` marks eligible, and dispatch re-checks that identity. A request pins one installation and generation, so it normally matches at most one record.

## Strict parsing

Each `parseWorker*` function returns `{ ok: true, value }` or `{ ok: false, issues }`. An issue is a closed code and a path of schema-defined keys. It never contains an input value or an input key.

- Input is copied from own enumerable data properties first. Inherited fields, accessors, symbols, class instances, array extras, deep or oversized input and non-finite numbers are refused as `unsafe_shape`.
- Unknown keys, duplicates inside arrays, out-of-range numbers, over-long strings and over-long arrays are refused.
- A parsed object cannot show a repeated key, because `JSON.parse` keeps the last one. To refuse a repeated key at any depth, parse the raw text with the `parseWorker*Text` entries (`parseWorkerRegistrationRequestText` and its siblings). They return `duplicate_key` or `malformed_json` and then apply the same validation. Text longer than 262,144 characters is `malformed_json`.
- Strings that look like a credential are refused as `secret_shaped`, and strings that look like a local path as `local_path`. [What is refused](#what-is-refused) lists the shapes. Activity names are names, never command lines: letters, digits, `_` and `-` in segments joined by single `.`, `:` or `/` (for example `payments:charge`), at most 128 characters.

### What is refused

A field that starts with one of these is refused:

- a credential prefix: `sk`, `pk` or `rk` followed by `-` or `_`, `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `xox` and one of `abprs` and `-`, `glpat-`, `AKIA`, `ASIA` or `eyJ`;
- `Bearer`, `Basic` or `Token` and a space, in any case;
- `/`, `~`, `.` or a drive letter such as `C:\`, in free text.

These are refused anywhere in a field: a URL (`://`), a run of 40 or more token characters, and in free text a backslash or `/..`. A field that is wholly three dot-separated runs of eight or more characters is read as a JWT.

Inside other text, a shape is refused only where a token or a path starts:

- A token starts at the start of the field or after any character that is not a letter or a digit, so `task-queue` holds no `sk-` key. A prefix alone is ordinary there (`keys/pk-import`, `checkout-sk-notifications-v2`, `orders-sk-3f4e5d6c7b8a`), so what follows it must look like a key: an AWS key identifier is `AKIA` or `ASIA` and 16 capitals or digits; `eyJ` starts a part, between `-` or `_`, of 16 or more; `sk`, `pk` and `rk` are followed directly by 20 or more unbroken letters and digits, or by a vendor marker (`ant-`, `proj-`, `svcacct-`, `admin-`, `or-v1-`, `live_` or `test_`) and, later in the same token, 16 or more; a GitHub or GitLab prefix is followed by 16 or more characters, and a Slack one by 10 or more with a digit.
- `Bearer` must be followed by at least six credential characters. `Basic` and `Token` are ordinary words, so what follows either must hold six or more unbroken letters and digits with both in them: `Claude Basic gpt-4o-mini`, `Session token v2.0.1` and `access token model` are accepted.
- A path starts after a space or one of `=` `:` `,` `;` `|` `(` `[` `{` `<` or a quotation mark, and is `~/`, `~name/`, `./`, `../` or a drive letter and `/`; a `/` followed by a name counts after any of those but `:`, and after `>`. So `task-queue/orders.v2`, `orders / payments` and `orders:/priority` are accepted.
- A home directory, `/Users/` or `/home/` and a name, is refused after any character other than a letter, a digit, `.`, `_` or `-`, and after a flag such as `-C` or `--cwd`. So `team/home/alerts` is accepted.

This is a check of shape. It is not proof that a value holds no secret or names nothing on a machine: a short or unusual credential, a password in plain words, an encoded `Basic` credential or a `Token` with no digit in it, a path such as `cwd:/srv/x` or `node/Users/alice`, and a JWT inside other text that does not start with `eyJ` all pass. A field may also be refused by a rule above although it holds nothing secret: an identifier of 40 or more token characters, such as one ending in a UUID, is one. A Worker must not put a secret or a local path in any field.

Known limits of the check, where the answer is not the one a reader would give:

- `checkout-pk-processCustomerRefund` is refused: `pk-` and 20 or more unbroken letters is the shape of a key.
- `eu-sk-admin-reconciliationjobs` is refused: `sk-` with a vendor marker and a long word after it is the shape of a key.
- `OAuth bearer tokens` is refused: any six characters after `bearer` count.
- `OpenAI basic o4mini` is refused: `o4mini` holds letters and digits, as an encoded credential does.
- `app:/home/alerts` is refused: a home directory after `:` is also how `cwd:/home/alice` names one.
- `n Token abcdefghijklmnop` is accepted: nothing after `Token` holds a digit.
- `node:/root/x` is accepted, as `cwd:/srv/x` is: after `:`, only `/Users/` and `/home/` name a directory.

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

A home can be restored from an older copy that has forgotten a paid call. `WorkerPositionRequestSchema` is how a Worker says where its home stands: a `count` that it moves on before each paid call, with a new random `marker`. `decideWorkerPosition` judges it against the position held for that installation and attempt, and a refusal means that the home is an older copy. Prove the caller as for a status read, and keep a `moved` position with a write conditional on both the binding and the position that were read. Forget the held position when a new attempt starts. The rule can't tell when the home and the control plane were restored from one backup, because they agree.

## Conformance

`@lostgradient/backchannel/worker-testing` runs the rules above against a host you supply. It imports `zod` and its sibling modules only, so a Node or Bun consumer needs no engine, database or test runner for it. A passing run shows that your host answers these calls correctly. It does not prove your engine integration, your proof of possession or your deployment.

### Plugging in a host

Implement `WorkerConformanceSubject` over your host and control plane, and return a fresh one for each scenario. `runWorkerConformance` never throws for a failing subject. It returns one result per scenario, so assert on the results with whatever runner you use.

```ts
import {
  runWorkerConformance,
  type WorkerConformanceEnvironment,
  type WorkerConformanceSubject,
} from '@lostgradient/backchannel/worker-testing';

export async function conformanceFailures(
  createSubject: (environment: WorkerConformanceEnvironment) => WorkerConformanceSubject,
) {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), 60_000);
  try {
    const results = await runWorkerConformance(createSubject, { signal: limit.signal });
    return results.filter((result) => !result.passed);
  } finally {
    clearTimeout(timer);
  }
}
```

The environment carries what your subject must be provisioned with:

- `now` is the only clock to read. Scenarios move it, and never sleep.
- `installations` are two installations in separate scopes. Each owner is the only principal for its installation, may run `sendEmail` there and has local permission enabled. Registrations echo the installation's `bindingId`.
- `heartbeatPolicy` is the policy to assign to every registration.
- `adapterFor` returns the `WorkerEngineAdapter` of one installation. Ask its `admit`, read authority again once it answers and only then call `start`. `dispatchWorkerActivity` does the second read and the start, and never calls `admit`, so a host asks `admit` itself. When `admit` answers `admitted: false`, the dispatch is refused, with any outcome and reason the refusal table above pairs, and nothing starts for it. Every `start` is counted as an effect, and must carry the request and attempt that `dispatch` was given, on that installation's engine.
- `beforePairingCommit` is awaited between reading a pairing record and the conditional write that depends on it, such as at the top of a `WorkerPairingStore`'s `commit`. It returns at once unless a scenario is racing pairing commands, and then holds each until all of them have got that far or answered, so two commands read before either writes. A host that serializes pairing commands with a lock awaits it before taking the lock.

A host need not learn of a revocation as it happens. After one, the scenarios require a heartbeat for the revoked registration to be rejected, and a host has learned of the revocation by the time its `heartbeat` call answers. From then on, a running attempt's `currentAuthority` is refused. A revocation between `admit` and `start` needs no heartbeat, because authority is read again there. Any outcome and reason the refusal table above pairs is accepted, and nothing may start.

`pair` and `register` receive what you would parse from the wire, so parse it with the production parsers. Each caller has a verified `authority` and a made-up secret `proof`. `publicRecord` returns the summaries, errors and activity traces your host shows. Summaries must name each installation, errors must hold something after a refusal and traces must name each dispatched operation. The kit reads them, every answer and every rejection for the secrets it planted, and reads summaries for the credential handle.

### Hangs

The kit keeps no deadline of its own. A call that never settles is reported, by the name of the step that made it, only when the `signal` you pass aborts. Without a signal, your test runner's limit is the only one, and it cannot name the step.

Abort the signal from a timer that keeps the process alive, as the example does. The timer behind `AbortSignal.timeout` does not: in a plain Node script, a call that never settles then ends the process with exit code 13 before any step is named.

The kit never waits, so it cannot see work a host starts later from a timer of its own. It counts effects when a scenario's last call answers, again after `publicRecord` and again after `dispose`.

### Scenarios

`workerConformanceScenarios` lists each scenario's name, expected final state, effect count and safe refusal. An effect is one call to the engine's `start`.

| Scenario | Effects | Expected final state | Safe refusal |
| --- | --- | --- | --- |
| `pairing-once` | 1 | One active binding at pairing generation 1 | A repeated claim or start is not ok and changes nothing |
| `simultaneous-claims` | 1 | One identity holds the active binding | The other identity is not ok, sees no status and cannot register |
| `session-replacement` | 1 | The replacement is live at the next generation | Old-generation heartbeats are rejected and its dispatch is `changed` |
| `stale-heartbeat` | 1 | The Worker is live again after a newer heartbeat | A replay is `stale_sequence`, and past the freshness window dispatch is `offline` |
| `lost-response` | 1 | The lost claim is active and the retried registration is live | A retried claim is not ok and a retransmitted heartbeat is `stale_sequence` |
| `transient-disconnection` | 1 | The same generation resumes with its sequence | Past the freshness window dispatch is `offline` |
| `exact-reconnection-identity` | 1 | Only the live Worker echoing the live generation resumed | Dispatch to a replaced generation is `changed` |
| `engine-refuses-admission` | 1 | The Worker is live and the admitted dispatch started | The dispatch the engine would not admit is refused and nothing starts for it |
| `revocation-during-admission` | 0 | The binding is revoked and nothing started | Dispatch is refused, and registration and heartbeat are rejected |
| `revocation-during-execution` | 1 | The binding is revoked while one attempt had started | After a heartbeat the running attempt reads its authority as refused |
| `cross-principal-refusal` | 1 | The first installation is untouched by the second owner and machine | Another principal dispatches as `revoked`, `grant_principal_mismatch` |
| `redaction` | 1 | Summaries, errors and traces describe the work and hold no planted secret | Malformed and secret-shaped input is refused without being echoed |

A lost dispatch response has no scenario, because the contract owns no queue, lease or retry and so requires no idempotent redelivery.

`workerConformanceVectors` holds one sample payload of each kind the scenarios send or receive. Each passes its production parser.
