# Workspace and process lifecycle contract

Status: proposed draft for owner review; COR-3065 (C14.2), COR-3095 (C14.3) and COR-3096 (C14.4) have since implemented the clauses under their Handoffs, and each of those clauses states what shipped, while the current-state tables keep the revision read below. Issue: COR-3064 (C14.1). Revision read: `cea584732918610125c423f2a36c2378ef7ad675` (`origin/main`, 2026-12-11). Every current-state row was read from source or documentation at that revision; no test was run to write this document, and a row that rests on documentation alone says `unverified`.

## Scope and reading guide

A host outside this repository, Sempiternal's hosted agent service (SEM-107 and SEM-109), implements this contract against three packages without depending on Interborough. SEM owns the hosted service and the isolation boundary. Corvidae owns the reusable primitives. This document records what the packages guarantee today, proposes the missing pieces, and lists the choices the repository could not settle. It changes no code.

| Package | Role | Entry points |
| --- | --- | --- |
| Bungalow, `packages/bungalow` | Durable workspace home: identity, configuration, secrets, content locations, single-instance lock | `@lostgradient/bungalow`, `@lostgradient/bungalow/conformance` |
| Ventriloquist, `packages/ventriloquist` | Terminal session core, wire protocol, Bun pipe and PTY helpers, WebSocket host | `@lostgradient/ventriloquist`, `@lostgradient/ventriloquist/bun`, `@lostgradient/ventriloquist/websocket`, `@lostgradient/ventriloquist/conformance` |
| process-lease, `packages/process-lease` | Process identity, owner records, reclaim guards, owned leases and process groups | `@lostgradient/process-lease` |

How to read it:

- A current-state result is `supported` (the source at the revision does what the row says), `unsupported` (no code at the revision; the evidence names where it would live) or `unverified` (a README or contract document says so and the source was not read to confirm it).
- A clause is a **Guarantee** (the packages hold it today), **Host** (what a host must provide) or **Proposed** (a new surface). A type, field or function that appears in no current-state table is proposed, and the word `proposed` follows its first use in each section.
- Each section ends with a failure-results table: one result for each lifecycle event, including the unhappy ones.
- A proposal to change the terminal wire protocol or Bungalow's on-disk layout, both one-way doors, appears only under Open choices.

Two decisions bind the contract. Terminal attachments stay ephemeral (COR-436, [terminal contract](../terminal/contract.md)): no reconnect, resume or output replay. The owner decided on 2026-12-11 that "reconnect" for COR-3065 means a returning client opens a new session and is told the prior process's fate from a durable record of each session's final state. Clauses PER-3 to PER-7 propose that record.

## Finished work this contract builds on

| Issue | What it settles | Where this contract uses it |
| --- | --- | --- |
| COR-436 | Ephemeral terminal contract, failure table, cleanup state machine | CAN-1, CLN-1, PER-2 |
| COR-2044 | One immutable workspace identity per host; state of another workspace refused | IDN-1 |
| COR-2055, COR-2072 | Workspace-scoped secret providers and preparation receipts | Host requirements 6, OC-11 |
| COR-2659 | Disposable-resource authority and redaction | PER-3, OWN-6 |
| COR-3084 | Artifact reference and lifecycle contract: opaque references, checksums, ownership metadata, retention, missing, deleted and denied outcomes | PER-3, RES-6, OC-12 |
| COR-3045 | Credential boundaries: scoped use, rotation, revocation, redaction | CLN-9, OC-11 |

## Identity

### Current state

| Capability | Result | Evidence |
| --- | --- | --- |
| A durable workspace identity bound to one backing store (a marker locally, an object key remotely); a store that names another workspace is refused | supported | `packages/bungalow/src/bungalow.ts`, `packages/bungalow/src/remote.ts` |
| A deployment identity, a ULID created on first open and never replaced when malformed | supported | `packages/bungalow/src/ulid.ts`, `packages/bungalow/src/bungalow.ts` |
| A host-chosen workspace identity that differs from the deployment identity (a configured value that differs is refused) | unsupported | `packages/bungalow/src/bungalow.ts` |
| A remote home claims its database for the workspace through a host callback before the identity is published | supported | `packages/bungalow/src/remote.ts` |
| A session identity, a lowercase UUID chosen by the client, unique within one subject's slot while that slot object lives | supported | `packages/ventriloquist/src/protocol/message-fields.ts`, `packages/ventriloquist/src/session/session-slot.ts` |
| Attachment generations issued from one counter per slot, never repeated within the slot | supported | `packages/ventriloquist/src/session/session-slot.ts` |
| A session identity or generation that stays unique across a host restart (the used set and the counter are memory only) | unsupported | `packages/ventriloquist/src/session/session-slot.ts` |
| A subject identity returned by the host's authentication, never taken from the client | supported | `packages/ventriloquist/src/websocket/websocket-types.ts` |
| A process identity: pid with start time, process group with leader start time, owner token | supported | `packages/process-lease/src/lock-records.ts`, `packages/process-lease/src/process-identity.ts` |
| The identity of a Ventriloquist session's child recorded anywhere | unsupported | `packages/ventriloquist/src/bun/process-types.ts` |
| A link between a workspace, a session and a process (no package imports another, and a session carries no workspace field) | unsupported | `packages/ventriloquist/src/session/session-types.ts` |

### Proposed contract

1. **IDN-1 Guarantee.** A workspace identity is bound to its backing store at first open and refused when the store, the configured value or the remote database claim disagrees. It is trusted host configuration, never a request value ([Bungalow README](../../packages/bungalow/README.md#remote-mode); COR-2044).
2. **IDN-2 Guarantee.** A Ventriloquist session identity is an opaque lowercase UUID the host treats as untrusted; a slot refuses a replacement that reuses one (`identity-reused`) and an attach to a retired one (`stale-session`).
3. **IDN-3 Guarantee.** process-lease compares a start time only when one is recorded. `isSameProcess(pid, undefined)` is true for any live pid, and `isProcessGroupAlive` accepts any live group when `leaderStartedAt` is undefined (`packages/process-lease/src/process-identity.ts`). Only the owned-lease path requires a string `pidStartedAt` and refuses a reused owner process (`packages/process-lease/src/owned-process-lease.ts`).
4. **IDN-4 Host.** The host maps each authenticated subject to exactly one workspace identity before `authorize` runs, keeps that mapping outside the client's control, and uses it for `slotFor` and for every record key. The server option `workspaceIdFor(subject)` is that mapping: it runs before `authorize`, and a throw or an answer that is not a short string closes the socket with 1013 (COR-3065).
5. **IDN-5 Proposed.** An `ExecutionKey` (proposed) is the tuple `workspaceId`, `subject`, `sessionId`, all opaque strings, and keys every durable record. The three identifier families stay separate types; the link is data in a record, not an import. Ventriloquist's record types take `workspaceId` as a plain string so the package never imports Bungalow.
6. **IDN-6 Proposed.** Uniqueness across restarts: `SessionRecordStore.begin` is the fence. It refuses any `sessionId` that already has a record under the same `workspaceId` and `subject`, and the server answers with close code 1008, the code `identity-reused` uses today, without starting anything and without writing a `closed` record that would falsify the one that exists. Uniqueness holds while the record is retained (OC-3).
7. **IDN-7 Proposed.** When the backend learns the child's identity it reports `processIdentity` (proposed, an optional `ProcessBackend.processIdentity()` the session reads once, after cleanup): `pid`, `pidStartedAt`, `processGroup` and `processGroupStartedAt`, the names and string forms process-lease records. Wherever a record drives retirement, the start time and group start time are required, not optional: a report without them is dropped, a record without them is never trusted to signal a process, and its result is `unknown`. The record trusts them only after a fresh compare against the live process (IDN-3). The Bun helpers report none.

### Failure results

| Event | Result |
| --- | --- |
| Persisted marker names another workspace, or a configured identity differs from the deployment identity | The open rejects with `BungalowStateError`, releases the lock and returns no handle |
| Remote database claim rejects | The open rejects and `workspace-id` is not published |
| Client names a session identity already used in the slot | `identity-reused`, close 1008, no process started |
| Client names a session identity that has a durable record, including after a restart (IDN-6) | `begin` refuses it, close 1008, no process started, the existing record untouched |
| Recorded pid now has a different start time | process-lease refuses (`Refusing a reused owner process`) and signals nothing |
| A start time cannot be read | process-lease throws and takes no lease; the identity stays unproven |

## Mounts

### Current state

| Capability | Result | Evidence |
| --- | --- | --- |
| Named content locations: a mode 0700 directory locally, an object-store prefix remotely; reserved and malformed names refused | supported | `packages/bungalow/src/bungalow.ts` |
| Absolute, normalized roots; a relative root is refused | supported | `packages/bungalow/src/resolve-root.ts` |
| A read-only handle on a home that takes no lock and writes nothing | supported | `packages/bungalow/src/bungalow.ts` |
| Entries inside a root that are links, FIFOs or multiply linked files are refused | supported | `packages/bungalow/src/entry-guard.ts` |
| A process working directory that must be absolute, and a complete explicit environment | supported | `packages/ventriloquist/src/bun/process-validation.ts`, `packages/ventriloquist/src/bun/process-types.ts` |
| A mount declaration (source, target, access, lifetime) | unsupported | `packages/ventriloquist/src/bun/process-types.ts` |
| Confining a child to a directory or to declared paths | unsupported | `documentation/terminal/security-and-budgets.md` |
| A separate security principal for each home (local homes trust the same operating-system user) | unsupported | `packages/bungalow/README.md` |
| Remote content addressed as a file system path | unsupported | `packages/bungalow/src/bungalow.ts` |

The one existing exposure of paths to agents is an Interborough consumer; see Ownership boundaries.

### Proposed contract

1. **MNT-1 Guarantee.** Content is handed out only by name from a home bound to one workspace identity, in the location kinds `ContentLocation` states. A local home's directory trust is the operating-system user; it is not isolation.
2. **MNT-2 Guarantee.** A launch's executable, arguments, working directory and environment are explicit, validated, copied and frozen before anything starts; nothing is inherited from the host process or passed through a shell.
3. **MNT-3 Host.** The host decides which paths a child can see and enforces it in its `createProcess` backend (a container, bind mount, chroot or sandbox). Neither Bungalow nor Ventriloquist confines a child.
4. **MNT-4 Proposed.** A `MountDeclaration` (proposed) has `id` (unique in the launch, same pattern as a content name), `source` (a Bungalow `ContentLocation` of kind `directory`, or an opaque host reference), `target` (absolute, normalized, inside the child's view), `access` (`read-only` or `read-write`) and `lifetime` (`session` or `workspace`). The launch carries `mounts` (proposed on `LaunchSnapshot`); Ventriloquist validates it (unique ids, non-overlapping targets, known access and source kinds) and freezes it as it does the profile. Shipped in COR-3095: `parseMounts` and `LaunchSnapshot.mounts`, at most 32 mounts, `directory` sources only (OC-7), ids matching `^[a-z0-9][a-z0-9-]*$` up to 64 characters, and a typed `ResourceDeclarationError` (`invalid-mounts`) that names a field and never its value.
5. **MNT-5 Proposed.** A backend states `supportsMounts` (proposed on `ProcessBackend`); the Bun helpers state `false`. A launch with mounts on a backend that does not support them fails startup as `unsupported-runtime`. A mount is never silently ignored. Shipped in COR-3095: the session refuses such a launch at `start()` without starting the backend, and the server starts it before the client attaches, so the client is told `unsupported-runtime` by name.
6. **MNT-6 Proposed.** The backend's `cleanup()` releases `session` mounts and reports the result in the outcome vocabulary (CLN-1); the host releases `workspace` mounts when the workspace ends. Shipped in COR-3095: the session reads `cleanup()`'s outcome as it reads any release, so a rejected release is `incomplete`, a release that misses the deadline is `unknown`, and either quarantines the slot.
7. **MNT-7 Proposed.** A read-only attachment (`AttachmentGrant` of `read-only`) governs input only. It says nothing about the file system, and only `access` does.

### Failure results

| Event | Result |
| --- | --- |
| A declaration is invalid (relative target, duplicate id, overlap, unknown access) | Launch validation throws, as an invalid profile does today: close 1011, nothing started |
| The backend does not support mounts | Startup failure `unsupported-runtime`, no attachment |
| A mount source is missing when the child starts | The backend's `start()` rejects: `spawn-failed`, generation revoked, quarantine if uncertain |
| A session mount cannot be released | Cleanup `incomplete`; the slot is quarantined |
| Whether a mount was released cannot be established (host crash) | No final record; the fate reads `unknown` (PER-5) |
| A source has no path (remote content) | Rejected as an invalid declaration |

## Persistence

### Current state

| Capability | Result | Evidence |
| --- | --- | --- |
| Deployment identity and workspace marker persisted with a temporary file, a rename and a directory sync | supported | `packages/bungalow/src/bungalow.ts`, `packages/bungalow/src/entry-guard.ts` |
| Configuration persisted with revision-checked writes whose results are `committed`, `conflict`, `read-only`, `unsupported`, `unavailable` or `unknown` | supported | `packages/bungalow/src/configuration.ts` |
| Immutable secret versions with a durable operation journal and a publication state machine | supported | `packages/bungalow/src/secret-provider.ts` |
| A remote home survives replacement of the application process; local scratch and logs do not | unverified | `packages/bungalow/README.md` |
| Session state (process, connection and cleanup axes, quarantine) | unsupported | `packages/ventriloquist/src/session/session.ts` |
| The final state of a session: `SessionClosedSummary` is delivered once as an in-memory event and as `Session.closed`, and nothing writes it | unsupported | `packages/ventriloquist/src/session/session-types.ts` |
| A quarantine that survives a host restart | unsupported | `packages/ventriloquist/src/session/session-slot.ts` |
| Output or input history, or replay | unsupported | `documentation/terminal/contract.md` |
| An owner record installed whole by one rename, with synced file and directory | supported | `packages/process-lease/src/owned-process-lease.ts`, `packages/process-lease/src/lock-records.ts` |
| Reclaiming a dead owner's recorded process group, verified by start time and gate token | supported | `packages/process-lease/src/owned-process-lease.ts` |
| An owned lease for a workspace directory that is not a git worktree: a dead owner's recorded group is retired and a reused pid is refused (OC-6 probe, COR-3065) | supported | `packages/process-lease/src/retire-non-worktree.integration.test.ts` |
| Checkpoint, restore or environment pinning | unsupported | `packages/bungalow/src/bungalow.ts` |

### Proposed contract

1. **PER-1 Guarantee.** A Bungalow home's identity, configuration revisions and secret versions survive restarts; a wrong store is refused. This contract proposes no change to Bungalow's on-disk layout.
2. **PER-2 Guarantee.** Ventriloquist session state is memory only. A restart is a new session, and no input or output is persisted, resumed or replayed (COR-436).
3. **PER-3 Proposed, C14.2.** A `SessionRecord` (proposed) is the durable record of one session, keyed by `ExecutionKey` (IDN-5), carrying a `version` (1) so a reader meets no format it does not know, in two phases:
   - `started`, written durably before the backend starts: mode (`pty`, `pipe` or `output-only`), `profileId` by name only, dimensions, grant, `startedAt` and `hostIncarnation` (an optional opaque id of one host process start). When the launch declared one, `environmentRef` (OC-10, an opaque string, COR-3096) is recorded here and copied to `closed`. COR-3095 extended only the `closed` phase (below): the declared `limits` (RES-3) and mount ids are not recorded in `started`, and stay deferred until a reader needs them.
   - `closed`, written once after `Session.closed` resolves: the `SessionClosedSummary` fields `cause`, `process`, `cleanup`, `drain` (state and `unavailableBytes`) and `quarantined`, plus `closedAt`, `startFailureCode` when the backend named one (PER-5 reads it), and `processIdentity` (IDN-7) when the backend reported one. COR-3095 added `usage` (RES-5) and `steps` (CLN-8, each step's name and outcome with the opaque artifact reference strings it returned) as optional fields, so the record stays at version 1 and a record without them still reads; a reader from before COR-3095 refuses one that has them, and no such reader exists in the repository. COR-3096 added `environmentRef` to both phases the same way, and a `closed` phase must name the same ref as its `started` phase or none when `started` has none.
   - `attested`, outside both phases: the host's clearances of this session's quarantine, oldest first, at most sixteen (CLN-7). It is separate so that a session that crashed, and so has no `closed` phase, can still be attested.

   A record never holds the launch's environment or arguments, input or output bytes, a `ticket`, or a secret value; a profile appears by name only (COR-2659, COR-3045). The parser refuses any field the schema does not name, and its errors name a field and never its value. `process.failed.reason` and `signal` are short names, never free text.

4. **PER-4 Proposed, C14.2.** A `SessionRecordStore` (proposed) is supplied as `records` (proposed on `TerminalWebSocketServerOptions`), with `workspaceIdFor` (IDN-4). The server calls `begin(started)` after the slot admits the session and before `connection.receive`, which is before the backend starts. An earlier call, ahead of the slot, would be wrong: a slot refusal after an earlier `begin` would leave a `started` record that PER-7 reads as a crash. The slot is held from admission until the final record is durable, so it is never free between the session's close and its record. If `begin` rejects, nothing starts, no `closed` record is written and the connection closes 1013; if it refuses an existing key (IDN-6) the connection closes 1008. Once `begin` succeeded, `finish(key, closed)` runs after `Session.closed`, whatever ended the session, including a client that left during `begin`. `finish` is write-once: an identical repeat is accepted and different content conflicts, so the first record stands. If `finish` fails, the session outcome is unchanged, the host is told through `onRecordError` (proposed), the fate reads `unknown` and the slot stays quarantined until a retry (`retryRecordWrites`, which replays the same record) succeeds. A conflict never succeeds on retry, so the slot stays quarantined until the host replaces it. `server.close()` waits for the writes in flight.
5. **PER-5 Proposed, C14.2.** A `SessionFate` (proposed) is computed from a record and never stored. It states no more than the record holds. The rows are read in this order and the first that matches decides:

   | Record | Fate |
   | --- | --- |
   | No record under the key | `not-found` |
   | `started` only | `unknown`, reason `no-final-record` |
   | `closed`, cleanup `incomplete` or `unknown` | `unknown`, reason `cleanup-not-complete`, with the cleanup outcome and `quarantined` true |
   | `closed`, cause `process-exit`, `process` exited | `exited` with the recorded `exitCode` and `signal` |
   | `closed`, process never started or `failed` | `failed-to-start` with the session's reason and the start failure code when one was recorded |
   | `closed`, any other cause, cleanup `complete` | `killed-by-cleanup` with the cause (stop, disconnect, liveness expiry, authorization revoked, deadline and so on) |

   Cleanup that is not `complete` outranks an exit the record also holds: the process may still run, and the record says so. The cause decides `killed-by-cleanup`, not the `process` field: a session finalizes with the process state it has, so cleanup that ended the child before its exit was reported leaves `process` as `running` (`packages/ventriloquist/src/session/session.ts`).

6. **PER-6 Proposed, C14.2.** The store exposes `readFate(key)` (proposed), and the server exposes `readFate(subject, sessionId)`. The host takes `subject` from the authenticated principal, never from the request, and the server takes `workspaceId` from `workspaceIdFor`; a key under another subject or workspace reads `not-found`, never `forbidden`, so existence does not leak. A store failure rejects: it is never answered as `exited` or `not-found`. How a returning client receives the fate is OC-1; the contract fixes the record and the lookup, not the transport.
7. **PER-7 Proposed, C14.2.** Durable quarantine: when the host starts, it seeds each `SessionSlot` from the records (`SessionSlot.restore`, all of one subject in one workspace), and a subject with a `closed` record whose cleanup is not `complete`, or with a `started` record and no `closed` one, stays quarantined until a cleanup attestation clears it (CLN-7). Without this, a restart silently lifts a quarantine.
8. **PER-8 Host.** The host supplies a store that is durable before it acknowledges, has one writer for each key, and applies retention (OC-3). Retention never evicts the newest record or one PER-7 reads as a quarantine, because evicting it would silently lift the quarantine; `MemorySessionRecordStore` is the reference. A store backed by a Bungalow content location is a later choice (OC-2), not a requirement.
9. **PER-9 Proposed, C14.4.** An `environmentRef` (OC-10, proposed on `LaunchSnapshot`) is an opaque string the host defines and verifies, and the packages never interpret it. Shipped in COR-3096: it is validated (a string, not empty, not only whitespace, no control or broken character, at most 1,024 UTF-8 bytes) and read once, as an own data property of the launch (an accessor, an inherited value or a `__proto__` key is refused), copied and frozen with the launch, and recorded as that exact value. The server's `verifyEnvironment(ref)` runs after `authorize` and before the process is made, the slot taken or a record written: only `true` accepts, a refusal closes 1008, a throw closes 1013, a malformed ref or a ref with no verifier closes 1011, and a client that left while it decided starts nothing. The package cannot check what a ref names; pinning and enforcing it are the host's (OWN-2, SEM-109).
10. **PER-10 Proposed, C14.4.** Shipped in COR-3096: a `CheckpointDescriptor` (proposed, in Ventriloquist's neutral entry) is what a host persists to restore application state: `version` 1, `environmentRef`, the producing session's `ExecutionKey` as `key`, and `artifacts`, opaque references with the bounds of CLN-8's (at most 64, each at most 1,024 UTF-8 bytes, distinct). The parser refuses an unknown version, a missing or extra field, a wrong type, a `__proto__` key and an out-of-bound reference, each naming a field and never a value. A launch restores one with `restoreFrom`, which is parsed again before anything starts and must carry the same `environmentRef` as the launch: a missing or different one closes 1008 without calling the verifier. A restore starts a new session with a new identity (IDN-6), recorded under the same ref. The prior session's fate comes from its own record (PER-5), and nothing links the two sessions in a record. Two restores of one checkpoint by one subject race for the subject's slot; the loser closes 1013 before its process starts. The fence is per subject: single use of a checkpoint across subjects is the host's responsibility (OWN-2, SEM-109), through its store. There is no process-memory checkpoint, and none of open descriptors, terminal output or input history (PER-2, COR-436). See [the checkpoint and restore boundary](checkpoint-restore-boundary.md).

### Failure results

| Event | Result |
| --- | --- |
| The host restarts while a session runs | No cleanup runs and no final record exists; the fate reads `unknown` (`no-final-record`); the slot is quarantined at start (PER-7) |
| The `started` record cannot be written | The launch is refused with the `unavailable` denial (close 1013); nothing starts |
| The `closed` record cannot be written | The session outcome stands; the fate reads `unknown`; the slot stays quarantined; `onRecordError` fires |
| A second `closed` write differs from the first | Conflict; the first record stands |
| The store is unavailable during a lookup | The lookup rejects; it never answers `exited` or `not-found` |
| The key was evicted by retention | `not-found`, indistinguishable from never admitted (OC-3) |
| The host's `verifyEnvironment` answers anything but `true` | The launch is refused (close 1008); nothing starts and nothing is recorded (PER-9) |
| `verifyEnvironment` throws or rejects | The launch is refused with the `unavailable` denial (close 1013); nothing starts (PER-9) |
| The ref is malformed, or the server has no `verifyEnvironment` for a declared ref | Close 1011; nothing starts (PER-9) |
| A restore names no ref, or a ref other than its checkpoint's | Close 1008 before the verifier is called; nothing starts (PER-10) |
| A malformed checkpoint descriptor reaches `restoreFrom` | Close 1011; nothing starts (PER-10) |
| A configuration write outcome is uncertain | `unknown`; it is reconciled and never resent (supported today) |

## Cleanup

### Current state

| Capability | Result | Evidence |
| --- | --- | --- |
| Outcomes `complete`, `incomplete` and `unknown`, with the least certain of all sources and the backend winning | supported | `packages/ventriloquist/src/session/settle.ts`, `packages/ventriloquist/src/session/session.ts` |
| A pipe owns its process group: TERM, a grace, KILL, then `complete` only when the group is empty | supported | `packages/ventriloquist/src/bun/process-group.ts` |
| A PTY owns its whole session, read with `getsid(2)` before each signal | supported | `packages/ventriloquist/src/bun/process-session.ts` |
| A descendant that left the owned scope, or an unreadable process table, reads `unknown` | supported | `packages/ventriloquist/src/bun/owned-process.ts` |
| Owned output sources are canceled and borrowed ones only unsubscribed | supported | `packages/ventriloquist/src/session/output-source.ts` |
| A backend `cleanup()` that rejects is `incomplete` and one that misses the deadline is `unknown` | supported | `packages/ventriloquist/src/session/session.ts` |
| `incomplete` and `unknown` quarantine the slot and refuse a replacement | supported | `packages/ventriloquist/src/session/session-slot.ts` |
| A host-authorized clearance of a quarantine (the slot has no clear method) | unsupported | `packages/ventriloquist/src/session/session-slot.ts` |
| Cleanup of what a crashed host left running | unsupported | `documentation/terminal/security-and-budgets.md` |
| process-lease retires only a dead owner's group it can verify, and fails closed on a reused pid, a foreign lease or an unverified leader | supported | `packages/process-lease/src/owned-process-lease.ts` |
| `runOwnedProcessGroup` retires its group on exit and raises `OwnedProcessGroupUnverifiedError` when quiescence cannot be shown | supported | `packages/process-lease/src/owned-process-group.ts` |
| process-lease results in the `complete`, `incomplete`, `unknown` vocabulary (it throws or resolves) | unsupported | `packages/process-lease/src/index.ts` |
| Release of mounts, injected secrets, temporary files or artifacts at session end | unsupported | `packages/ventriloquist/src/bun/process-types.ts` |
| A Bungalow `close()` that releases the lock, is idempotent, and makes a closed handle throw `BungalowStateError` | supported | `packages/bungalow/src/bungalow.ts` |
| Defaults: session cleanup 5 s, TERM grace 1 s, observation window 2 s; process-lease budget 60 s with a 2 s TERM grace | supported | `packages/ventriloquist/src/session/session-types.ts` (the 5 s default; `packages/ventriloquist/src/session/session-budgets.ts` holds only the 1 s to 60 s range), `packages/ventriloquist/src/bun/process-types.ts`, `packages/process-lease/src/owned-process-lease.ts` |

### Proposed contract

1. **CLN-1 Guarantee.** `complete` means authority was revoked, queues drained or canceled, handles closed, the owned scope ended and the observations passed. `incomplete` means a required action was tried and its deadline or observation failed. `unknown` means ownership or absence could not be established. `incomplete` and `unknown` revoke authority, quarantine the slot and prevent replacement. There is no fallback cleanup, reset, replay or reuse ([security and budgets](../terminal/security-and-budgets.md#cleanup-state-machine)).
2. **CLN-2 Guarantee.** The owned scope is the process group for a pipe and the session for a PTY. A descendant outside it is `unknown`, never `complete`.
3. **CLN-3 Guarantee.** `Session.closed` resolves exactly once with the final summary, after drain and cleanup are known, and nothing is delivered after it.
4. **CLN-4 Guarantee.** process-lease never signals a process whose start time, gate token or group leader it cannot verify; a change of ownership during cleanup, an exhausted budget and a group that did not exit all throw rather than report success.
5. **CLN-5 Host.** The host provides any containment beyond the owned scope (container, cgroup, virtual machine) if an escaped descendant must read `complete`. Its backend `cleanup()` returns `unknown` when it cannot prove absence, and never `complete` by assumption. Cleanup of what the packages cannot see (mounts, injected secrets, temporary resources, artifacts) runs inside that `cleanup()` and folds into the outcome by the same worst-result rule.
6. **CLN-6 Proposed.** A classifier `cleanupOutcomeOf(retirement)` (proposed in process-lease, taking the promise `retireOwnedProcessLease` returns) maps a retirement to the vocabulary: resolved with the recorded group verified gone (`RetiredLease.processGroup`) is `complete`; a thrown `OwnedProcessLeaseError` of failure `did-not-exit` or `budget-expired` is `incomplete`; `OwnedProcessGroupUnverifiedError`, a change of ownership, a reused pid or group, an unverified lease, a retirement that resolved with nothing verified and any failure the package does not recognize is `unknown`. The class and its `failure` decide, never the message. A lost process is therefore reported as `unknown` unless it was verified gone.
7. **CLN-7 Proposed, C14.2.** A `CleanupAttestation` (proposed, in Ventriloquist's neutral entry) names the `sessionId`, `attachmentGeneration`, process-group or session identity, `observedChecks`, `authority` and `attestedAt`, the fields the security document lists. `SessionSlot.clear(attestation)` (proposed) lifts the quarantine only when the attestation names the quarantined session and generation: a live session's attachment generation, or `null` for a quarantine restored from a record (PER-7), which holds none, because `begin` runs before a generation is issued, or for a session that never attached. The package validates shape and match; it cannot manufacture the attestation or verify its checks, and a clear never lifts a record hold (PER-4). A clear is recorded as an additive `attested` entry on the record through `SessionRecordStore.attest`, which the host calls only after `clear` accepted it, because the record is what a restart reads as cleared and only the slot knows a live session's generation (the store itself refuses another session, and a generation other than `null` on a record with no `closed` phase); a restart reads only an attestation naming `null` as a clearance, so one that names a live generation holds for that process only; the original cleanup outcome is never overwritten.
8. **CLN-8 Proposed.** Cleanup steps are named: the launch may carry `cleanupSteps` (proposed), each an async callback bounded by the cleanup deadline. A step that rejects is `incomplete`, one that misses the deadline is `unknown` (the rule `releaseBackend` applies to a backend today), and the `closed` record keeps each step's name and outcome, so a record says which step failed. Shipped in COR-3095: `{ name, run }` on `SessionOptions.cleanupSteps` and `LaunchSnapshot.cleanupSteps`, at most 16, with distinct names of up to 64 characters. Steps run after the sources and the backend are released, alongside one another, each bounded by the cleanup deadline; the cleanup outcome is the worst of them and the backend's; and a step may return up to 64 opaque artifact reference strings of up to 1,024 UTF-8 bytes each, which the record keeps under its step (`closed.steps[].artifacts`). A malformed list is a failed step.
9. **CLN-9 Guarantee and Host.** An injected secret exists only in the frozen launch and the child's environment. The host resolves it at `authorize` from a workspace-bound provider, keeps no copy after the session closes, and never puts it in a record (PER-3). The packages put no launch environment in a message, a log line or a `SessionClosedSummary` (COR-3045). Shipped in COR-3095: The packages hold no copy of the launch environment after `Session.closed` resolves: `TerminalConnection.launch` and `Session.launch` read `undefined`, the session releases its backend reference, and the Bun pipe and PTY helpers drop their profile copy in `cleanup()`. A host-supplied backend's own copy remains the host's responsibility.

### Failure results

| Event | Result |
| --- | --- |
| The owned scope is empty after the observation window | `complete`; the slot accepts a session with a new identity |
| The scope is occupied after the KILL window, or a step rejects | `incomplete`; the slot is quarantined |
| A descendant left the scope, the process table is unreadable, or a step misses the deadline | `unknown`; the slot is quarantined |
| The host is killed | No cleanup runs and no record is final; the fate reads `unknown`; children may survive; a restart retires a recorded group only when process-lease can verify it |
| A non-pausable source overflows | At best `incomplete`; the slot is quarantined |
| process-lease finds a reused pid, a foreign lease or an unverified leader | It refuses and leaves the process alone; the result is `unknown` (CLN-6) |
| An attestation names another session or generation | `clear` is refused and the quarantine stands |

## Cancellation

### Current state

| Capability | Result | Evidence |
| --- | --- | --- |
| A client `terminate` frame revokes authority first, cancels unsent operations and runs cleanup | supported | `packages/ventriloquist/src/protocol/messages.ts`, `packages/ventriloquist/src/session/session.ts` |
| Host `stop`, `dispose` and `revokeAuthorization` on a session; `revokeSubject` and `revokeSession` on the server | supported | `packages/ventriloquist/src/session/session.ts`, `packages/ventriloquist/src/websocket/websocket-server.ts` |
| Expiry of the principal's lifetime, liveness expiry and disconnect each revoke and clean up | supported | `packages/ventriloquist/src/websocket/terminal-connection.ts`, `packages/ventriloquist/src/session/session-budgets.ts` |
| Closing a session that is still starting: the process becomes `failed` (`closed-during-startup`) and cleanup waits for the launch | supported | `packages/ventriloquist/src/session/session.ts` |
| An operation's fate is `accepted`, `failed`, `canceled` or `unknown`, and is never retried | supported | `packages/ventriloquist/src/session/session-types.ts` |
| The first cause of a close wins and is recorded as a `CloseCause` in memory | supported | `packages/ventriloquist/src/session/session-types.ts` |
| Retracting an operation already submitted | unsupported | `documentation/terminal/contract.md` |
| An `AbortSignal` on any entry point (no occurrence in the three packages' non-test sources) | unsupported | `packages/ventriloquist/src/session/session-types.ts`, `packages/process-lease/src/owned-process-group.ts`, `packages/bungalow/src/bungalow.ts` |
| process-lease forwards SIGINT, SIGTERM and SIGHUP to its group after verifying the gate | supported | `packages/process-lease/src/owned-process-group.ts` |
| Canceling Bungalow work in flight (`close()` is the only release) | unsupported | `packages/bungalow/src/bungalow.ts` |
| Canceling every session of one workspace in a call | unsupported | `packages/ventriloquist/src/websocket/websocket-server.ts` |

### Proposed contract

1. **CAN-1 Guarantee.** A cancellation request is not an acknowledgement. The acknowledgement is `Session.closed`, or the `cleanup-result` frame, carrying the outcome. This is the rule `documentation/runtime-contracts.md` states for `abort()` and `closed()`.
2. **CAN-2 Guarantee.** For any cause other than a natural end, authority is revoked synchronously before any await; unsent operations are `canceled` with explicit results; a submitted operation is not retracted; an operation in flight at close is `unknown` (`closed-before-acknowledgement`); nothing is retried.
3. **CAN-3 Guarantee.** The first cause wins; later causes only hurry the drain. A repeated stop returns the same `Session.closed`.
4. **CAN-4 Host.** The host decides when to cancel. Membership removal calls `revokeSubject`. Shutdown calls the server's `close()`, awaits each session's `closed`, and persists the records before exiting; a second signal during that wait is a crash and reads `unknown` (CAN-8). Canceling a workspace means the host iterates its subjects.
5. **CAN-5 Proposed.** `SessionOptions.signal` (proposed) takes an `AbortSignal`. Aborting follows the same path as `stop()` with the new `CloseCause` value `aborted` (proposed). The abort reason is not stored, because a free-form reason can carry secrets. An abort after close does nothing; an abort before the backend starts means no process starts and the fate is `failed-to-start`. Shipped in COR-3095: the signal is typed structurally (`AbortSignalLike`), a signal already aborted closes the session from its constructor, and an abort during a natural drain hurries it as `stop()` does while the cause stays `process-exit`.
6. **CAN-6 Proposed.** `OwnedProcessGroupOptions.signal` (proposed in process-lease): aborting forwards SIGTERM to the verified group, as its signal handlers do, then retires it. A group that cannot be verified raises `OwnedProcessGroupUnverifiedError`, which CLN-6 reads as `unknown`.
7. **CAN-7 Proposed.** A deadline is a cancellation. When RES-4 enforces a limit, expiry takes the same path as CAN-5 with the cause `deadline-exceeded` or `output-limit-exceeded` (proposed), with the same ordering and acknowledgement. Shipped in COR-3095: once any close is under way a limit has no effect, so expiry after a natural exit leaves the cause `process-exit` and the drain untouched.
8. **CAN-8 Proposed, C14.2.** The close cause enters the `closed` record (PER-3), so the fate names why the process ended (PER-5). The cause is not added to the wire: the client keeps receiving the `cleanup-result` outcome only (OC-1). A cancellation that never reached `Session.closed` (a host crash) has no cause and reads `unknown`.

### Failure results

| Event | Result |
| --- | --- |
| Cancel before the process starts | No process; the fate is `failed-to-start`; acquired sources are released; the slot is reusable when that cleanup is `complete` |
| Cancel while an operation is in flight | The in-flight operation is `unknown`, queued ones are `canceled`, none is retried |
| Cancel and cleanup `complete` | The record keeps the first cause; the fate is `killed-by-cleanup` |
| Cancel and cleanup `incomplete` or `unknown` | The slot is quarantined; the fate is `unknown` |
| A second cancel, or an abort after close | No effect; the same `Session.closed` result |
| The host dies before a cancel is acknowledged | Nothing is acknowledged; the fate is `unknown` |
| process-lease cannot verify the group at signal time | No signal is sent; `OwnedProcessGroupUnverifiedError` (`unknown`) |
| Cleanup runs past its deadline | `unknown` |

## Resource metadata

### Current state

| Capability | Result | Evidence |
| --- | --- | --- |
| Seven session budgets with ranges, failing closed (a `RangeError`) on a missing, non-finite, fractional or out-of-range value | supported | `packages/ventriloquist/src/session/session-budgets.ts` |
| Transport limits: frame size, buffered bytes, handshake, ping and authentication deadlines, connection cap | supported | `packages/ventriloquist/src/websocket/websocket-limits.ts` |
| Process cleanup budgets: TERM grace and observation window, with ranges | supported | `packages/ventriloquist/src/bun/process-types.ts` |
| One live session per slot; how many sessions a subject may hold is the host's `slotFor` | supported | `packages/ventriloquist/src/session/session-slot.ts`, `packages/ventriloquist/src/websocket/websocket-types.ts` |
| An attachment bounded by the principal's `expiresInMilliseconds` | supported | `packages/ventriloquist/src/websocket/websocket-types.ts` |
| Output accounted in the final summary as `unavailableBytes` | supported | `packages/ventriloquist/src/session/session-types.ts` |
| The measured cost of a PTY session (a worker thread, descriptors, resident memory) | unverified | `documentation/terminal/security-and-budgets.md` |
| CPU, memory, process count, disk or network limits | unsupported | `packages/ventriloquist/src/bun/process-types.ts` |
| A wall-clock limit on a session independent of the principal | unsupported | `packages/ventriloquist/src/session/session-types.ts` |
| Usage figures (CPU time, peak memory, bytes in and out) | unsupported | `packages/ventriloquist/src/session/session-types.ts` |
| Ownership metadata on leases and secret operations: pid, start, command, working directory, time, token; id, workspace, key, state | supported | `packages/process-lease/src/lock-records.ts`, `packages/bungalow/src/secret-provider.ts` |
| Ownership metadata on a session (workspace, owner, times) | unsupported | `packages/ventriloquist/src/session/session-types.ts` |
| Secret injection into a process as a package feature (the host builds the environment) | unsupported | `packages/ventriloquist/src/bun/process-types.ts` |
| Artifact capture | unsupported | `packages/bungalow/src/bungalow.ts` |

### Proposed contract

1. **RES-1 Guarantee.** Every budget is a whole number with its unit in the name, range-checked, and never clamped; a missing, non-finite, negative, fractional or unitless value fails closed.
2. **RES-2 Host.** The host chooses budgets and the number of sessions a subject may hold. It enforces CPU, memory, process count, disk and network limits in its `createProcess` backend; the packages hold none of them.
3. **RES-3 Proposed.** `ResourceLimits` (proposed on `LaunchSnapshot.limits`) has optional `wallClockMilliseconds`, `totalOutputBytes`, `cpuMilliseconds`, `memoryBytes` and `processCount`. It is validated and frozen with the launch. An absent field means no limit was declared. Shipped in COR-3095: `parseResourceLimits` accepts only these keys, each a positive safe integer.
4. **RES-4 Proposed.** Ventriloquist's core enforces `wallClockMilliseconds` (from session start, on the injected clock) and `totalOutputBytes`, through CAN-7. A backend states `enforcedLimits` (proposed on `ProcessBackend`) for the others. A declared limit the backend does not enforce fails startup as `unsupported-runtime`, so a limit is never silently ignored. Shipped in COR-3095: the output limit counts every byte a source gave up, dropped ones included, the chunk that crosses it is delivered up to the limit, and `SessionClock.now()` supplies elapsed time.
5. **RES-5 Proposed.** `ResourceUsage` (proposed) in the `closed` record has `wallClockMilliseconds` and `outputBytes`, which the core always measures, and optional `cpuMilliseconds` and `peakMemoryBytes` from the backend. A figure the backend cannot measure is absent, never zero. Shipped in COR-3095: `usage` is an optional field of the `closed` phase and of `SessionClosedSummary` (always present there), so the record stays at version 1 and a record written before it still reads.
6. **RES-6 Proposed.** A record carries its `ExecutionKey`, `startedAt`, `closedAt` and `hostIncarnation`, and each resource the host attaches (mounts, artifacts) names that key as its owner. An artifact appears as an opaque reference string only; its checksum, retention and outcomes follow COR-3084 and stay with the host. Shipped in COR-3095: the references sit under the cleanup step that returned them.
7. **RES-7 Host.** SEM's resource accounting reads the records. A consumer treats an absent figure as unknown.

### Failure results

| Event | Result |
| --- | --- |
| A limit is invalid | Launch validation throws: close 1011, nothing started |
| A declared limit the backend does not enforce | Startup failure `unsupported-runtime`, no attachment |
| The wall-clock limit expires | Cancellation with cause `deadline-exceeded`, then cleanup; the fate is `killed-by-cleanup` when cleanup is `complete` |
| The output limit is exceeded | The same, with cause `output-limit-exceeded` |
| The host's enforcer kills the child for memory or CPU | The child exits with a signal; the fate is `exited` with that signal; the package cannot tell enforcement from a crash |
| A usage figure cannot be measured | The field is absent |
| A session budget is exceeded (input, output, operation queue) | The existing typed failure, as the terminal failure table states; unchanged |

## Ownership boundaries

### Current state

| Capability | Result | Evidence |
| --- | --- | --- |
| Bungalow, Ventriloquist and process-lease declare no dependency on Interborough, import none of its packages, and import none of each other | supported | `packages/bungalow/package.json`, `packages/ventriloquist/package.json`, `packages/process-lease/package.json` |
| Interborough consumer of Bungalow: it owns the database and content kind tables that resolve a home's locations (`startHost` takes replacements) | supported | `applications/interborough/src/host/locations.ts` |
| Interborough consumer of process-lease: its supervisor takes the owned lease | supported | `applications/interborough/src/host/supervisor.ts` |
| Interborough consumer exposing paths to agents: a plugin of read-only tools for configured absolute roots, with no mount, session or process concept; the only workspace surface coupled to Interborough | supported | `plugins/workspace/src/plugin.ts` |
| Bungalow ships a conformance suite as a package export | supported | `packages/bungalow/src/conformance.ts` |
| Ventriloquist ships a conformance suite as a package export (its cases are internal test support) | unsupported | `packages/ventriloquist/src/conformance/conformance.test-support.ts` |
| A reference host and the browser half of the terminal exist in this repository; neither is Interborough | unverified | `packages/ventriloquist/README.md` |

### Proposed contract

1. **OWN-1 Guarantee.** The three packages depend on neither Interborough nor each other. The proposals keep that: records link identities by opaque string fields, never by import.
2. **OWN-2 Host.** SEM owns the hosted service, tenant and network isolation, process sandboxing and credential issuance (SEM-107), and resource accounting, pinned environments and application checkpoint restoration (SEM-109). Corvidae owns the types, state machines, validation, record shapes and conformance cases. A responsibility is the host's unless a clause says a package guarantees it.
3. **OWN-3 Guarantee.** The Interborough consumers named above keep working unchanged. No clause names an Interborough type, and no clause requires an Interborough change; Interborough consumes the same surfaces as any other host.
4. **OWN-4 Proposed.** Each Guarantee clause gets a conformance case exported from the package that owns it. Bungalow's export stands; exporting Ventriloquist's cases is OC-9.
5. **OWN-5 Guarantee.** Ventriloquist's Bun helpers and process-lease run on macOS and Linux under Bun. Bungalow also runs on Node 22 or later with an injected lock. Windows is unsupported. A host on another platform supplies its own `createProcess` backend and lease substitute.
6. **OWN-6 Guarantee.** No record, log or wire message may carry a secret value, a token, a ticket or an environment (COR-2659, COR-3045). A host's service identity reads records of its own workspace only.

### Failure results

| Event | Result |
| --- | --- |
| A change makes a package import Interborough or another of the three | A breach of OWN-1; fixed in that change. No guard is claimed here |
| The host's platform is unsupported | Ventriloquist fails the start as `unsupported-runtime`; Bungalow throws `BungalowUnsupportedError`; process-lease throws at import |
| A host omits a required callback | Construction throws (`slotFor` is required; `authenticate` and `authorize` have no default) |
| A conformance case fails on a host's implementation | The host is not conformant for that clause (OC-9) |

## Host requirements

What a host outside this repository implements, as a checklist. Items 9 and 10 name proposed surfaces.

1. **Authentication.** Implement `authenticate` to return a trusted `subject` and a relative lifetime, or a typed denial ([`TerminalHostCallbacks`](../../packages/ventriloquist/src/websocket/websocket-types.ts), [The WebSocket host](../../packages/ventriloquist/README.md#the-websocket-host)).
2. **Authorization and launch.** Implement `authorize` to map the client's profile name to a whole immutable launch (`LaunchSnapshot`), resolve any secret the launch needs, and refuse a reused session identity (IDN-6) ([`AuthorizationRequest`](../../packages/ventriloquist/src/websocket/websocket-types.ts), [The WebSocket host](../../packages/ventriloquist/README.md#the-websocket-host)).
3. **`slotFor`.** Return the `SessionSlot` that holds a subject's session, decide how long it is kept, and seed it from records at start (PER-7) ([`slotFor`](../../packages/ventriloquist/src/websocket/websocket-types.ts), [The session core](../../packages/ventriloquist/README.md#the-session-core)).
4. **`createProcess`.** Turn a launch into a `HostedProcess`: the default is the Bun helper, and a host that isolates, mounts or limits a child supplies its own ([`CreateProcess`](../../packages/ventriloquist/src/websocket/websocket-types.ts), [The Bun helpers](../../packages/ventriloquist/README.md#the-bun-helpers)).
5. **Transport policy.** Supply `allowedOrigins`, and `trustedProxies` or the loopback development switch with `boundHostname` ([`TerminalWebSocketServerOptions`](../../packages/ventriloquist/src/websocket/websocket-types.ts)).
6. **The secret factory.** Supply `DeploymentSecretsFactory` for deployment inputs and `SecretProviderFactory` for workspace-bound versions ([`DeploymentSecretsFactory`](../../packages/bungalow/src/deployment-secrets.ts), [`SecretProviderFactory`](../../packages/bungalow/src/bungalow.ts), [Workspace secret providers](../../packages/bungalow/README.md#workspace-secret-providers)).
7. **The workspace claim.** Supply `DatabaseWorkspaceClaim` for a remote home: claim one fixed key atomically, accept only an identical binding, and reject conflicts regardless of connection spelling ([`DatabaseWorkspaceClaim`](../../packages/bungalow/src/bungalow.ts), [Remote mode](../../packages/bungalow/README.md#remote-mode)).
8. **The home lock.** Supply `AcquireLock` where the default `flock(2)` lock does not apply, such as a Node host or one with its own single-instance mechanism ([`AcquireLock`](../../packages/bungalow/src/bungalow.ts), [Running on Node](../../packages/bungalow/README.md#running-on-node)).
9. **The cleanup attestation.** Author the clearance that lifts a quarantine, naming the session, generation, process identity, observed checks, authority and time (CLN-7, proposed) ([The session core](../../packages/ventriloquist/README.md#the-session-core), [Ownership and threat model](../terminal/security-and-budgets.md#ownership-and-threat-model)).
10. **The session record store.** Supply `SessionRecordStore` as `records`, with `workspaceIdFor`, durable, write-once final records and a retention rule (PER-4, PER-8, proposed) ([Cleanup state machine](../terminal/security-and-budgets.md#cleanup-state-machine)).
11. **Revocation and shutdown.** Call `revokeSubject` and `revokeSession` when authority ends, and on shutdown call the server's `close()`, await each `Session.closed` and persist records before exit ([`TerminalWebSocketServer`](../../packages/ventriloquist/src/websocket/websocket-server.ts)).
12. **Isolation and limits.** Enforce containment, mounts and CPU, memory and process-count limits inside the backend (MNT-3, RES-2) ([`ProcessBackend`](../../packages/ventriloquist/src/session/session-types.ts)).
13. **The environment check and checkpoints.** Supply `verifyEnvironment` when a launch declares an `environmentRef`, pin and enforce the environment the ref names, serialize the application state and hold its artifacts, and guard a checkpoint's single use (PER-9, PER-10) ([the checkpoint and restore boundary](checkpoint-restore-boundary.md)).

## Open choices

Every choice below is now decided; the table keeps the original options and recommendation beside the decision and who made it (2026-12-11).

| ID | Choice | Options | Recommendation | Decision | Affects |
| --- | --- | --- | --- | --- | --- |
| OC-1 | How a returning client receives the prior fate (a wire-protocol door) | (a) a new server message in a new protocol version; (b) a field on the `capabilities` reply; (c) out of band: the host reads the record before the client reconnects | (c). It needs no wire change, which the owner's decision requires; the contract fixes the record and the lookup only | Coordinator: (c). It adopts the recommendation because the owner's reconnect decision allows no wire change | COR-3065 |
| OC-2 | Where records live | (a) host storage behind `SessionRecordStore`; (b) a named Bungalow content location in the workspace home; (c) a file store owned by Ventriloquist | (a), with a Bungalow reference store later. Option (b) adds a name inside Bungalow's on-disk layout, a one-way door | Coordinator: (a). It adopts the recommendation to avoid a Bungalow layout one-way door | COR-3065 |
| OC-3 | Retention and what a lookup returns after it | (a) keep forever; (b) keep the latest N for each subject; (c) a time limit | (b), with the owner picking N. An evicted key reads `not-found`, so the contract states the limit rather than claiming history. Coordinate with the retention rules of COR-3084 | Owner: (b). The latest N records for each subject slot are kept; N is a host setting with a documented default of 16, and an evicted record reads `not-found` | COR-3065 |
| OC-4 | Scope of a restored quarantine | (a) per subject slot; (b) per workspace; (c) per host | (a), which matches `slotFor` | Coordinator: (a). It adopts the recommendation because it matches `slotFor` | COR-3065 |
| OC-5 | Where the attestation type and `clear` live | (a) Ventriloquist's neutral entry; (b) private to each host | (a), so a conformance case can test that an attestation naming the wrong generation is refused | Coordinator: (a). It adopts the recommendation because the clearance can then be tested in conformance | COR-3065 |
| OC-6 | Whether recorded process identities can drive a restart-time retirement of a crashed host's groups | (a) the host calls process-lease with the recorded identity; (b) Ventriloquist depends on process-lease; (c) leave orphans `unknown` | (a), after a probe shows that `retireOwnedProcessLease` works for a workspace directory that is not a git worktree. Until then (c) | Coordinator: adopted conditionally. (a) once the probe shows that `retireOwnedProcessLease` works for a directory that is not a git worktree, and (c) until then. The probe belongs to COR-3065. Probe result (COR-3065, 2026-12-11): it passes, so (a) stands: `packages/process-lease/src/retire-non-worktree.integration.test.ts` retires a killed owner's group in a plain `mkdtemp` directory and refuses a reused pid and a reused group. The host launches under a lease and gate; a bare recorded pid is not enough (see the Ventriloquist README). | COR-3065 |
| OC-7 | Mount scope in the first release | (a) `directory` sources only, `read-only` and `read-write`; (b) also object-store sources the host materializes; (c) a separate workspace view type | (a). Remote content has no path, and the backend enforces | Coordinator: (a). It adopts the recommendation as the minimal first release | COR-3095 |
| OC-8 | The first resource limits and who enforces them | (a) core enforces wall clock and output bytes, host enforces the rest; (b) all host side; (c) all in the core | (a). The core can measure the first two on its injected clock, and the rest need an operating-system mechanism it lacks | Owner: (a). The core enforces wall clock and output bytes, and the host enforces CPU, memory and the rest | COR-3095 |
| OC-9 | Where `AbortSignal` is accepted, and whether Ventriloquist's conformance cases are exported | (a) `SessionOptions` only, with process-lease and Bungalow deferred; (b) all three packages; and, for conformance, export now or at COR-3097 | (a) for the signal; export the conformance cases at COR-3097. A Bungalow `signal` could stop an open only before the lock and the claim, because the claim is durable | Coordinator: (a) for the signal, and the conformance export at COR-3097. It adopts the recommendation because the export is then testable in conformance | COR-3095, COR-3097 |
| OC-10 | What identifies a pinned environment | (a) an opaque `environmentRef` string the host defines and verifies; (b) a structured definition the packages interpret | (a). The packages promise no process-memory checkpoint, only that the record names the environment the session ran in | Owner: (a). An opaque, host-defined `environmentRef`, with no process-memory checkpoint promise | COR-3096 |
| OC-11 | Secret injection | (a) the host resolves at `authorize` and the launch carries values; (b) a package hook resolves at spawn and drops the launch copy | (a), as today, with the record rule of PER-3 and the lifetime rule of CLN-9. Revisit (b) only if a copy of the launch must not outlive the spawn | Owner: (a). The host resolves secrets at `authorize` and the launch carries the values, with the no-values-in-records rule of PER-3 and the lifetime rule of CLN-9 | COR-3095 |
| OC-12 | Artifact capture | (a) opaque reference strings in the `closed` record, produced by a host cleanup step; (b) a package-defined artifact type | (a). COR-3084 owns the reference, checksum and retention contract and the packages must not duplicate it | Coordinator: (a). It adopts the recommendation because COR-3084 owns artifacts | COR-3095 |

## Handoffs

The clauses COR-3065 (C14.2) implements:

- IDN-5: the `ExecutionKey` tuple that keys every record.
- IDN-6: refusing, in `begin`, a session identity that already has a record.
- IDN-7: capturing `processIdentity` when the backend learns it.
- PER-3: the `started` and `closed` shapes of `SessionRecord`, with no environment, bytes or secrets.
- PER-4: `SessionRecordStore` and its write order (`begin` after slot admission and before `connection.receive`, write-once `finish`).
- PER-5: deriving `SessionFate` (`exited`, `killed-by-cleanup`, `failed-to-start`, `unknown`, `not-found`) from a record.
- PER-6: `readFate` scoped to the authenticated workspace and subject.
- PER-7: seeding each `SessionSlot` from records so a restart keeps a quarantine.
- CLN-6: the `cleanupOutcomeOf` classifier, so a lost process reports `unknown` unless it was verified gone.
- CLN-7: `CleanupAttestation` and `SessionSlot.clear`.
- CAN-8: recording the close cause in the `closed` record.

The clauses COR-3095 (C14.3) implements:

- MNT-4: `MountDeclaration` and `mounts` on the launch, validated and frozen.
- MNT-5: `supportsMounts` and the `unsupported-runtime` refusal.
- MNT-6: session mount release inside backend cleanup.
- CLN-8: named `cleanupSteps` and their recorded outcomes.
- CLN-9: the secret lifetime rule, with no value in a record or message.
- CAN-5: `SessionOptions.signal` and the `aborted` cause.
- CAN-6: `OwnedProcessGroupOptions.signal` in process-lease.
- CAN-7: deadline expiry as a cancellation.
- RES-3: `ResourceLimits` on the launch.
- RES-4: core enforcement of wall clock and output bytes, and `enforcedLimits`.
- RES-5: `ResourceUsage` in the `closed` record.
- RES-6: owner metadata and opaque artifact references on a record.

The clauses COR-3096 (C14.4) implements:

- PER-3: `environmentRef` on the `started` and `closed` phases of a record (OC-10).
- PER-9: the opaque `environmentRef` on the launch and the server's `verifyEnvironment`.
- PER-10: `CheckpointDescriptor`, `restoreFrom` and the new-session restore.

The clauses COR-3097 (C14.5) checks, without changing any of them:

- OC-9: Ventriloquist's host-facing conformance suites are exported as `@lostgradient/ventriloquist/conformance`, in Bungalow's shape (`check…` and `describe…` for each seam, rules with stable ids). They cover a host's record store, process backend, environment verifier and the interruption, cleanup and fate scenarios; [host conformance](host-conformance.md) maps each rule id to the clauses above and defines a host's support matrix. The internal cases for the core's own Guarantee clauses (`packages/ventriloquist/src/conformance/`) are not exported: COR-3097's criteria name the host seams only, so OWN-4 stands as written for them.
