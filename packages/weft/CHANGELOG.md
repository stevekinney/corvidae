# Weft changelog

## Unreleased

- `WeftServer.cancelQueuedTask(operationId, { onlyIf, reason })` ends a remote task only while no worker has it, and says whether it did: `cancelled`, `held`, `taken-before`, `ended` or `not-found`. The check is part of the write that ends the task. `cancelTask` is unchanged.
- `WorkerRegistry.workerDrainStartedAt(workerId)` says when the drain that holds a connected worker back began, by its own marker or one of its deployment or build.
- A pause of a paused schedule raises its `revision` and `updatedAt` and commits the caller's `additionalOperations`; its status, next run and skips stay. A caller that keeps a revision across such a pause is refused as stale. This holds for `engine.pauseSchedule`, `weft.schedules.pause`, its REST route and the command line alike.
- `engine.updateSchedule` takes `additionalOperations`, as a pause, a resume and a cancel do: the caller's own operations commit in the batch that updates the schedule, or neither does.
- A schedule whose occurrence can't start because the store couldn't be reached (an error, or a cause of it, with the code `STORAGE_UNAVAILABLE`) stays active, and the next poll tries the occurrence again. It was paused before. Any other failure of its timer still pauses it.
- A scheduled run whose `resolveWorkflowServices` answers `unavailable` fails before it begins, on every storage: `schedule:fired` is dispatched, the run is stored as `failed`, and no step runs. When that failure can't be stored, the run stays as it was recorded, still without running a step, and the next engine that recovers it asks the resolver again.
