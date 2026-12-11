# Pre-extraction persistence fixtures

These synthetic records were captured from Corvidae commit `5064e6f91129487b58338b02ca0d73db29da0553`. Each JSON file contains the storage keys and base64-encoded values emitted by that writer. The reader test loads these checked-in bytes into a fresh store. It never regenerates them.

| File | Capture | Expected behavior |
| --- | --- | --- |
| `input.json` | The SQLite child in `test/session-input-crash-child.ts` committed its first step and two session inputs, then was killed during the next step. | Recover the recorded run and session, preserve the initial conversation, deliver `first` and `second` once in admission order, and mark both receipts applied. |
| `schedule.json` | The SQLite child in `test/schedule-fire-crash-child.ts` created an interval schedule and was killed inside its first fire. | Recover the same fire, preserve the schedule and its next occurrence, and avoid firing the same occurrence twice. |
| `approvals.json` | The setup in `agent-file-restored-approvals.test.ts` saved two run snapshots and a session with two pending approvals before opening Bureau. | Restore each pending approval against its own run and agent definition. |
| `human-wait.json` | The old `tasks.start` API started a durable agent as `alice` and captured its store after `requestHumanInput` parked the run on `reply`. | Read that same wait as its owner, record and replay one answer, and complete the old run without regenerating the first step. |

Run the reader with

```sh
bun scripts/bun-test.ts packages/bureau/src/pre-extraction-compatibility.slow.test.ts
```

The crash captures were exported by scanning their SQLite stores after the child was killed. The approval capture was exported from the test's memory store immediately before Bureau was created. Marker fields identify the recorded run, session and schedule. The fixture values are synthetic.

The input and approval readers use 2026-12-08T09:35:37.000Z, after both captures and the input writer's process and workflow leases expired, and before the two input command deadlines. The schedule reader uses the recorded occurrence and advances its clock with each maintenance tick. These clocks keep the replay independent of the date on which the tests run.

The human-wait writer used 2026-12-08T09:34:38.000Z and no workflow lease. The extracted driver reads the existing run and session IDs in the receiving Bureau's scope. It can read an old session-addressed input once that exact run has durably promoted the input. These captures reopen the existing checkpoint, mailbox, schedule, and review records directly, so the supported upgrade needs no offline rewrite.
