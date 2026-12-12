# Host conformance examples

Runnable examples for [the host conformance suites](../../../documentation/workspace/host-conformance.md). `release:check` type-checks every block here against the package's published entry points, so an example cannot drift from the exports it imports.

## A record store under `bun:test`

`create` makes a fresh, empty store for each rule. It returns a store that can also `list` what it holds, because a host reads its records back at start to seed each `SessionSlot` (PER-7) and the rules check what a restart would read.

```ts
import { describe, test } from 'bun:test';

import { MemorySessionRecordStore } from '@lostgradient/ventriloquist';
import { describeSessionRecordStore } from '@lostgradient/ventriloquist/conformance';

describeSessionRecordStore(
  { describe, test },
  { create: ({ retainPerSubject }) => new MemorySessionRecordStore({ retainPerSubject }) },
);
```

## An environment verifier under `node:test`

Each rule asks the subject's own `verify` through the decision the WebSocket host ships, so the verifier under test is the host's, and a verifier that accepts every reference fails ENV-2. `acceptedRef` is a reference `verify` accepts and `rejectedRef` one it does not.

```ts
import { describe, test } from 'node:test';

import { describeEnvironmentVerifier } from '@lostgradient/ventriloquist/conformance';

const approved = new Set(['registry.example/build@sha256:aaaa']);

describeEnvironmentVerifier(
  { describe, test },
  {
    verify: (environmentRef) => approved.has(environmentRef),
    acceptedRef: 'registry.example/build@sha256:aaaa',
    rejectedRef: 'registry.example/build@sha256:bbbb',
  },
);
```

## A process backend built on the Bun helpers

`create` receives the scenario and the launch the session passes and returns a process: its backend, its output sources and how its exit is reported. The helpers of `@lostgradient/ventriloquist/bun` return exactly that. The Bun helpers keep their copy of the launch environment where only they can reach it and drop it in `cleanup()`, so this host passes no `heldEnvironment` and PB-5 reports `not-applicable`. A host with its own backend passes `heldEnvironment`, a function that answers whether that backend still holds the environment after cleanup, and PB-5 then runs.

```ts
import { describe, test } from 'bun:test';

import { createPipeProcess } from '@lostgradient/ventriloquist/bun';
import { describeProcessBackend } from '@lostgradient/ventriloquist/conformance';

describeProcessBackend(
  { describe, test },
  {
    create: (scenario, launch) => {
      const keepRunning = scenario === 'run-until-stopped' ? '; exec sleep 600' : '';
      return createPipeProcess({
        profile: {
          executable: '/bin/sh',
          argumentList: ['-c', `printf '%s\\n' "$CONFORMANCE_LINE"${keepRunning}`],
          workingDirectory: '/',
          environment: { ...launch.environment, CONFORMANCE_LINE: launch.line },
        },
      });
    },
  },
);
```
