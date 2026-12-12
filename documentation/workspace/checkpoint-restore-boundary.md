# The checkpoint and restore boundary

Status: shipped in COR-3096 (C14.4). It implements OC-10, PER-3, PER-9 and PER-10 of the [workspace and process lifecycle contract](lifecycle-contract.md), and the owner decision of 2026-12-11 behind them. The code is in `packages/ventriloquist`; the [README](../../packages/ventriloquist/README.md#pinned-environments-and-application-checkpoints) holds a checked example.

## What is promised

A supported application checkpoint is restored into a new session in the pinned environment it was taken in. Nothing more.

- **A pinned environment is a name, not a definition.** It is an opaque `environmentRef` string the host defines, such as an image digest, and the host verifies. The packages never interpret it: they cannot check what a ref names, pull an image, or enforce a sandbox. Pinning, enforcing and verifying belong to the host (OWN-2, SEM-109).
- **The ref is recorded.** A launch's `environmentRef` is validated and frozen once with the rest of the launch, checked by the host's `verifyEnvironment(ref)`, and then written to the session's `started` record and copied to its `closed` record. The field is optional in both, and `SESSION_RECORD_VERSION` stays 1, so a record written before it still reads.
- **A checkpoint carries the ref of the session that produced it.** A `CheckpointDescriptor` holds `version` (1), `environmentRef`, the producing session's `ExecutionKey` as `key`, and `artifacts`: the host's opaque references to the application state it serialized, at most 64 of them, each at most 1,024 UTF-8 bytes and distinct (the bounds of a cleanup step's references).
- **A restore runs in the recorded ref, or not at all.** A launch restores a checkpoint with `restoreFrom`. The launch's `environmentRef` must be present and equal the descriptor's. The host's `verifyEnvironment` is then called with that ref, and only an answer of `true` lets the session start.

## What a restore is

A restore is a launch like any other, with two extra fields.

1. The host authorizes the request, reads its stored checkpoint, parses it with `parseCheckpointDescriptor`, and returns a launch that carries `environmentRef` and `restoreFrom`. Which principal may restore which checkpoint is the host's decision in `authorize`: the package does not compare the descriptor's `key` with the authenticated subject.
2. The server validates the launch again. The restore path parses whatever descriptor the launch carries and refuses a malformed one, so a value the host never parsed is checked here too. A well-formed plain object is snapshotted: the host changing it afterwards, even during the verifier call, has no effect on what is verified, recorded or restored. An accessor, an inherited value or a `__proto__` key is refused unread. A missing ref, a different ref, a malformed ref or a malformed descriptor starts nothing.
3. The server calls `verifyEnvironment(ref)` before it makes the process, takes the slot or writes a record. Nothing exists while the host decides, so a refusal, a throw, or a client that left in the meantime leaves nothing to undo.
4. The session starts with a new identity. Its `started` record names the same ref, and so does its `closed` record.

The packages open no artifact reference. Resolving each one, putting the state back where the application expects it, and checking it still exists and is intact (COR-3084) are the host's, and usually happen in the backend the host's `createProcess` returns.

## The identity is new

A restore is never a resume. The client opens a new session with a fresh identity, and the store refuses an identity that already has a record (IDN-6), so the producing session's own identity cannot be reused for the restore. Nothing links the two sessions in a record: the new session's record does not name the checkpoint it came from, and the checkpoint's `key` is only the producer's.

What became of the prior session still comes from its own record. `readFate(subject, sessionId)` answers for the producer exactly as it did before the restore (PER-5, PER-6), whether the process exited, was killed by cleanup or left the slot quarantined. A restore neither repairs nor clears it.

## Failure results

| Event | Result |
| --- | --- |
| `verifyEnvironment` answers anything but `true` | Close 1008; no process, slot hold or record |
| `verifyEnvironment` throws or rejects | Close 1013; nothing starts |
| The client leaves while `verifyEnvironment` decides | Nothing starts; the slot stays free |
| The launch has `restoreFrom` and no `environmentRef`, or a different one | Close 1008, and the verifier is not called |
| The ref is malformed, or the descriptor is | Close 1011; nothing starts |
| A launch declares a ref and the server has no `verifyEnvironment` | Close 1011; a record never claims an environment nobody checked |
| The `started` record cannot be written | Close 1013; nothing starts, and the slot is free for another restore |
| Two restores of one checkpoint race for one subject | One wins the subject's slot; the other closes 1013 before its process starts |

The last row is the whole of the packages' fence, and it is per subject: the slot admits one session for a subject. Single use of a checkpoint across subjects is the host's responsibility (OWN-2, SEM-109): the host consumes the checkpoint in its own store, because the package keeps no registry of checkpoints.

## What is not supported

- **Process memory.** There is no process-memory checkpoint, and the packages promise none (OC-10). A restore starts a new process.
- **Open descriptors, terminal output and input history.** None of them is saved or replayed. Terminal attachments stay ephemeral: no reconnect, resume or replay (COR-436, PER-2).
- **A structured environment definition.** The packages do not read an image reference, a digest, a registry or a flake. Hosts that need one encode it in the ref and verify it themselves.
- **A checkpoint registry or retention.** What is stored, for how long, and who may read it are the host's (COR-3084 owns the artifact reference and lifecycle contract).

## One-way doors

The `CheckpointDescriptor` field names (`version`, `environmentRef`, `key`, `artifacts`) and the `environmentRef` field on `started` and `closed` are persisted formats. They change only with a new `version`. The wire protocol and Bungalow's on-disk layout are untouched (OC-1, OC-2).
