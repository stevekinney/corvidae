# Weft changelog

## Unreleased

- `engine.cancel(workflowId, { expected: { status, claimEpoch } })` cancels a workflow only while it has that status and that claim, checked in the batch that ends it. Otherwise it answers `changed` and writes nothing. `engine.claimHolder(workflowId)` also returns the claim's `epoch`. `engine.cancel(workflowId)` stays as it is.
- A timer poll that can't read the store no longer ends the process with an unhandled rejection. An engine dispatches `cleanup:warning` with the source `timerPoll`, and the next poll reads the same timers again. A `Scheduler` used alone takes `onPollFailed`, and writes to `console.error` without it.
- A schedule whose occurrence can't start because the store couldn't be reached (an error, or a cause of it, with the code `STORAGE_UNAVAILABLE`) stays active, and the next poll tries the occurrence again. It was paused before. Any other failure of its timer still pauses it.
- A scheduled run whose `resolveWorkflowServices` answers `unavailable` fails before it begins, on every storage: `schedule:fired` is dispatched, the run is stored as `failed`, and no step runs. When that failure can't be stored, the run stays as it was recorded, still without running a step, and the next engine that recovers it asks the resolver again.
