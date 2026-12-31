# Weft changelog

## Unreleased

- A scheduled run whose `resolveWorkflowServices` answers `unavailable` fails before it begins, on every storage: `schedule:fired` is dispatched, the run is stored as `failed`, and no step runs. When that failure can't be stored, the run stays as it was recorded, still without running a step, and the next engine that recovers it asks the resolver again.
