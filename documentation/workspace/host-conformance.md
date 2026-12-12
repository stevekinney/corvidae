# Host conformance suites

A host that runs Ventriloquist's workspace sessions brings four things the packages cannot supply: a record store, a process backend, an environment verifier, and the durable form of what it writes. `@lostgradient/ventriloquist/conformance` exports the tests that prove each of them meets [the lifecycle contract](lifecycle-contract.md), so a host proves it in its own repository without any Corvidae application code. The suites are neutral: they import no test runner, no `bun:*` or `node:*` module, and nothing from `applications/` or `plugins/`, and `tsconfig.neutral.json` type-checks them with the rest of the neutral program.

They drive the real `Session` core and `SessionRecorder` over the fixture transport and a `ManualClock`. They never start a server or open a socket (the WebSocket host is Corvidae's own code, not a host seam), read no wall clock and wait on no timer: each wait is a promise the core or the store returns (`Session.closed`, a store result, a frame the transport reports).

## Running the suites

Each seam has a `check…` function, which rejects with a message naming the first rule the subject breaks and otherwise resolves with a report of every rule, and a `describe…` function, which registers one test for each rule with a `{ describe, test }` runner from `bun:test` or `node:test`. A failure names the subject, the rule id and the rule's statement and nothing else: never a compared value, key, path or cause, because the subject may hold a secret. Every test name starts with its rule id.

Under `bun:test`, a record store:

```ts
import { describe, test } from 'bun:test';

import { MemorySessionRecordStore } from '@lostgradient/ventriloquist';
import { describeSessionRecordStore } from '@lostgradient/ventriloquist/conformance';

describeSessionRecordStore(
  { describe, test },
  { create: ({ retainPerSubject }) => new MemorySessionRecordStore({ retainPerSubject }) },
);
```

Under `node:test`, an environment verifier, with the rule ids to run listed from the same module:

```ts
import { describe, test } from 'node:test';

import {
  CONFORMANCE_RULES,
  describeEnvironmentVerifier,
} from '@lostgradient/ventriloquist/conformance';

const approved = new Set(['registry.example/build@sha256:aaaa']);

describeEnvironmentVerifier(
  { describe, test },
  {
    verify: (environmentRef) => approved.has(environmentRef),
    acceptedRef: 'registry.example/build@sha256:aaaa',
    rejectedRef: 'registry.example/build@sha256:bbbb',
  },
);

export const environmentRules = CONFORMANCE_RULES.filter(({ seam }) => seam === 'environment');
```

A process backend. `create` receives the scenario and the launch the session passes and returns a process: its backend, its output sources and how its exit is reported. The helpers of `@lostgradient/ventriloquist/bun` return exactly that, so a Bun host passes them through; `heldEnvironment` is the host's own question, because only the host knows where its backend keeps its copy:

```ts
import { describe, test } from 'bun:test';

import { createPipeProcess } from '@lostgradient/ventriloquist/bun';
import { describeProcessBackend } from '@lostgradient/ventriloquist/conformance';

const held = new WeakSet<object>();

describeProcessBackend(
  { describe, test },
  {
    create: (scenario, launch) => {
      const keepRunning = scenario === 'run-until-stopped' ? '; exec sleep 600' : '';
      const hosted = createPipeProcess({
        profile: {
          executable: '/bin/sh',
          argumentList: ['-c', `printf '%s\\n' "$CONFORMANCE_LINE"${keepRunning}`],
          workingDirectory: '/',
          environment: { ...launch.environment, CONFORMANCE_LINE: launch.line },
        },
      });
      held.add(hosted.backend);
      return hosted;
    },
    heldEnvironment: (backend) => held.has(backend),
  },
);
```

The two scenarios are the whole vocabulary a backend must provide. `exit-after-output` writes `launch.line` and then a newline and exits with code 0. `run-until-stopped` writes the same line and keeps running until the session stops it. `launch.environment` carries a canary value: the rules fail a host that lets it into a record, a summary or a fate (INT-8) or keeps it after cleanup (PB-5).

The interruption suite takes the store and the backend together (`createStore` and `createBackend`, the two functions above) and the compatibility suite takes `createStore`, which must return a store that can also `list` what it holds (`ListableSessionRecordStore`): a host reads its records back at start to seed each `SessionSlot` (PER-7), and the compatibility rules read them back the same way.

## Rules and the clauses they check

Each rule has a stable id. The prefix names the seam: `SRS-` the record store, `PB-` the process backend, `INT-` the interruption, cleanup and fate scenarios, `ENV-` the environment verifier and `CMP-` compatibility. `CONFORMANCE_RULES` lists every id with its statement and clauses, in the order the suites run them, and a test in this repository fails when a row below is missing or names the wrong clause.

| ID | Rule | Contract clauses |
| --- | --- | --- |
| SRS-1 | `begin` refuses an existing key and never overwrites it | IDN-6, PER-4 |
| SRS-2 | `finish` is write-once: an identical repeat is accepted, a different one conflicts and the first stands | PER-3, PER-4 |
| SRS-3 | Retention keeps the latest N records of a subject, exempts the newest and any quarantine-holding record, and reads an evicted key as `not-found` | PER-8, PER-7, OC-3 |
| SRS-4 | `readFate` is scoped by workspace and subject, and a key under another reads `not-found` | PER-6, IDN-4 |
| SRS-5 | `attest` refuses a mismatched session or generation, and a matching attestation clears the quarantine | CLN-7, PER-7 |
| SRS-6 | Malformed records are refused with a `SessionRecordError` and change nothing | PER-3, PER-8 |
| PB-1 | A process that writes a line and exits delivers the line and reports a natural exit | CLN-3, CAN-8 |
| PB-2 | A stop of a running process leads to cleanup, and its outcome is reported as `complete`, `incomplete` or `unknown` | CLN-1, CAN-2 |
| PB-3 | A mount or limit the backend does not state support for is refused before `start` as `unsupported-runtime` | MNT-5, RES-4 |
| PB-4 | A process identity the backend reports is well-formed | IDN-7 |
| PB-5 | After cleanup the backend holds no copy of the launch environment | CLN-9 |
| INT-1 | A transport that closes during output runs cleanup, and the `closed` record names the disconnect | CAN-2, CAN-8, PER-5 |
| INT-2 | A wall-clock limit that expires closes the session with the deadline cause | RES-4, CAN-7 |
| INT-3 | Output beyond the byte limit closes the session with the output-limit cause | RES-4, CAN-7 |
| INT-4 | An abort closes the session with the abort cause and the summary shape of a stop | CAN-5, CAN-8 |
| INT-5 | A cleanup step that rejects yields `incomplete` and one that misses its deadline yields `unknown` | CLN-8, CLN-1 |
| INT-6 | A step's artifact references reach the `closed` record within the 64-reference and 1,024-byte bounds | CLN-8, OC-12 |
| INT-7 | A `started` record with no `closed` record reads as a quarantine, and a matching attestation clears it | PER-5, PER-7, CLN-7 |
| INT-8 | No launch environment value appears in any record, summary or fate | CLN-9, PER-3 |
| ENV-1 | An accepted reference starts the session, and its `started` and `closed` records both name it | PER-9, OC-10 |
| ENV-2 | A rejected reference, and a verification that throws or rejects, start nothing and write no record | PER-9, OC-10 |
| ENV-3 | A restore from a checkpoint that names a different reference than the launch starts nothing and never asks the verifier | PER-10, OC-10 |
| CMP-1 | Each frozen fixture parses with the shipped parsers and parses to itself | PER-3, PER-10 |
| CMP-2 | Each record fixture round-trips through the host store unchanged | PER-3, PER-8 |
| CMP-3 | The checkpoint descriptor round-trips through JSON and its parser | PER-10 |

The compatibility fixtures are exported with the suites, as frozen values: `PRE_USAGE_RECORD_FIXTURE` is a version 1 record in the shape written before COR-3095 (no `usage`, `steps` or `environmentRef`), `FULL_RECORD_FIXTURE` carries every optional field the schema names, and `CHECKPOINT_DESCRIPTOR_FIXTURE` is a version 1 `CheckpointDescriptor`. A record outlives the code that wrote it, so a store that is upgraded must still hold and return them unchanged.

Two rules check a clause through a small model of the host. ENV-1 to ENV-3 run the verifier through the admission the server performs (a restore under a different or missing reference is refused before the verifier is asked, only an exact `true` accepts, and a throw or rejection refuses), so they prove the verifier answers as that admission needs; the server's own tests prove its wiring. INT-7 stands in for a host that crashed by writing a `started` record and nothing after it.

## The host's support matrix

A host states, for each rule id, one of three results and a reason. The suites produce the first and third themselves; the second is the host's own decision and is never inferred.

- `supported`: the host registers the rule and it passes. The reason names the host component that provides it.
- `unsupported`: the host does not provide what the rule requires, and says why. It does not register the rule, so the gap is visible rather than hidden by a skipped test.
- `not-applicable`: the suite reports it itself, because the subject lacks what the rule needs. The `check…` report carries the reason, and the `describe…` case is registered with it in its name where the subject already shows it. Three rules can be `not-applicable`. PB-3 is, when the backend states support for mounts and for every limit the rule declares. PB-4 is, when the backend reports no process identity. PB-5 is, without a `heldEnvironment`, because CLN-9 leaves a host backend's own copy to the host.

A host keeps its matrix beside its tests:

| ID | Result | Reason |
| --- | --- | --- |
| SRS-1 to SRS-6 | supported | The host's durable store, run against its own database |
| PB-1, PB-2 | supported | The host's container backend |
| PB-3 | not-applicable | The container backend states `supportsMounts` and lists every limit |
| PB-4 | not-applicable | The container backend reports no process identity |
| PB-5 | supported | The backend drops its environment copy in `cleanup()` |
| INT-1 to INT-8 | supported | The store and backend above, together |
| ENV-1 to ENV-3 | supported | The host's image-digest verifier |
| CMP-1 to CMP-3 | supported | The same store, through `list` |

A rule that cannot pass is never relaxed: the contract's clause stands, and the host is not conformant for it (the lifecycle contract's failure results, OC-9).

## Bungalow's suites

`@lostgradient/bungalow/conformance` exports the same shape for what a host brings to the workspace home: `checkRootLock` and `describeRootLock` for a single-instance lock, `checkDeploymentSecrets` and `describeDeploymentSecrets` for a deployment-secret store, `checkSecretProvider` and `describeSecretProvider` for a secret provider, and `checkBungalow` and `describeBungalow` for a whole home. Its rules are described by name rather than by id; see [the Bungalow README](../../packages/bungalow/README.md). A host that brings both packages runs both sets, and the process-lease conformance (CLN-4, CLN-6) is out of scope here.
