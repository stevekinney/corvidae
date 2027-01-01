# Weft changelog

## Unreleased

- `engine.cancel(workflowId, { expected: { status, claimEpoch } })` cancels a workflow only while it has that status and that claim, checked in the batch that ends it. Otherwise it answers `changed`, writes nothing, and the workflow goes on. A renewal keeps the claim, so it isn't detected. `engine.claimHolder(workflowId)` also returns the claim's `epoch`. `engine.cancel(workflowId)` stays as it is.
- A timer poll that can't read the store no longer ends the process with an unhandled rejection. An engine dispatches `cleanup:warning` with the source `timerPoll` once when the store goes and once when it's back, and the next poll reads the same timers again. A `Scheduler` used alone takes `onWarning`, and writes to `console.error` without it.
- A stored timer that can't be decoded no longer keeps every other timer from firing. It stays stored and is skipped, and one `cleanup:warning` with the source `timerPoll` names its key.
- A pause of a paused schedule raises its `revision` and `updatedAt` and commits the caller's `additionalOperations`; its status, next run and skips stay. A caller that keeps a revision across such a pause is refused as stale. This holds for `engine.pauseSchedule`, `weft.schedules.pause`, its REST route and the command line alike.
- `engine.updateSchedule` takes `additionalOperations`, as a pause, a resume and a cancel do: the caller's own operations commit in the batch that updates the schedule, or neither does.
- A schedule whose occurrence can't start because the store couldn't be reached (an error, or a cause of it, with the code `STORAGE_UNAVAILABLE`) stays active, and the next poll tries the occurrence again. It was paused before. Any other failure of its timer still pauses it.
- A scheduled run whose `resolveWorkflowServices` answers `unavailable` fails before it begins, on every storage: `schedule:fired` is dispatched, the run is stored as `failed`, and no step runs. When that failure can't be stored, the run stays as it was recorded, still without running a step, and the next engine that recovers it asks the resolver again.
