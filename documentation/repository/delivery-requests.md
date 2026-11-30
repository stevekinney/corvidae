# Delivery requests

`deliver.ts` lands only from a coordinator-approved request: a digest-pinned JSON file (`DeliveryRequest` in `scripts/chef/delivery-completion.ts`), an approval recorded against it in the execution state, and a `main.yml` run on the exact head bound to it. `scripts/chef/delivery-request.ts` writes all three and dry-runs the checks. Its header is the full usage; this file holds the reasoning.

## Release ready work independently

Deliver each verified issue or compatible batch as soon as its required checks, review and authorization are in place. Keep the project audit open independently. An unrelated unfinished audit row or blocked batch member does not hold a ready change. If splitting the batch releases independent work sooner, preserve each issue's scope and verify the resulting candidates.

During an owner hold, keep ready candidates visible in the existing [execution record](../../.agents/skills/chef/references/execution-record.md#the-note). For each ready candidate record the issue, branch, exact base and head, check and review receipts, and the hold reason and release condition. On release, reconcile the queue with remote state, then deliver the ready candidates. Report which issues landed and their merge revisions. For anything stalled, name the failing observable or missing decision, who can resolve it, and the next action.

Verify the exact candidate diff against its scoped issue criteria. For an app fix, trace the real route or entry point into any shared code, styles and tokens it relies on. If a prerequisite is absent from current `main` and the candidate, include it in the delivery or land it first. Capture the consumer screen on that candidate. A screenshot from a historical integration is evidence for that integration.

## Prepare, then check, then deliver

Run coordinator commands from a trusted default-branch checkout with `bun --no-env-file`, using `delivery-request.ts prepare --worktree <candidate>` or `targeted-run.ts --worktree <candidate>` to supply the worker checkout as data. Before a new required dispatch, Chef dispatches or reuses the trusted default branch's credential-free hosted preflight for the exact candidate, merge base, and request. Retry the same command after that preflight finishes; a failed check, mismatched receipt, or changed candidate refuses the expensive dispatch. The workflow has no cache credentials and does not persist checkout credentials. Reading a request or recovering an existing run does not repeat the preflight. Discretionary dispatch still needs its own coordinator decision. A worker can continue to run its own copy without coordinator credentials.

When `targeted-run.ts` plans or validates fixture slugs for a separate worktree, it reads the generated `.playwright/manifest.json` from the candidate's browser-fixtures workspace. The worker's focused checks prepare that manifest before handoff.

- `prepare` runs once per accepted head. The branch is pushed and contains `--base` (the current `origin/main`). With `--project`, the run holds that project's Linear lease (`linear.ts lease`) until `deliver.ts` finishes: the lease's execution-state authority (`project:<id>`, owner `linear:<run>`) is the request's. Without a project, the run must instead hold every member's current `issue:<identifier>` authority. `prepare` freezes those accepted assignments and authorities under the operation lock before its request-key lock; a retry re-reads every claim, reconciles only an identical frozen batch, and refuses changed membership, plan, base, or head rather than dispatching again. It prints the file under the main checkout's `tmp/chef/requests/`, its sha256 digest and the run id.
- `check --file <json> --digest <sha256>` runs what `deliver.ts` runs before it merges, from a checkout that has the head fetched: the request loads, the approval and the current base, head and integration tree match, `validateDeliveryCiEvidence`, and `validateLandingEvidence`. It prints each refusal and exits 0 only when `deliver.ts` would proceed past verification. What `deliver.ts` checks after that, `check` does not: the lease, the published branch, reverts, the guards, review threads and the route. A moved base needs no new evidence run (owner decision, 2026-11-21): `check` and `deliver.ts` accept it when the request's base is an ancestor of the current one and the head merges into it without a conflict (`scripts/chef/moved-base.ts`), whatever `main` gained, and refuse a conflict naming its paths.
- A pull request lands with `merge-gate.ts`, which follows the same moved-base rule. Only a conflict goes back to the worker: merge `main` into the branch, push, and prepare again.

An interface change lands when its exact-head comparison shows no regression against `main` and every design row is `matches` or `deferred`. The owner decision of 2026-11-29 replaced the coverage ledger and the project waiver. Both delivery routes check the same copied comparison evidence beside the coordinator execution state. Independent release review and green nightly evidence still gate release.

Run `bun scripts/chef/evidence-plan.ts --base <merge-base> --json` on the candidate and capture each required specification in a separate comparison run using the same head and baseline. For shared paths with no concrete selection or a whole-suite selection, use the specifications named by the independent reviewer for each path. Record one report with `--capture-diff` and its verdicts with `--capture-screens`. If more runs are required, supply `--additional-captures <file>` to `design-verdict.ts record`. The file is a JSON array such as `[{"diff":"health-states/diff-report.json","screens":"health-states/verdicts.txt"}]`. Resolve both paths relative to the list file, keep each workflow's `scope.json` beside its report, and omit `screens` when that report has no changed screens. The union of recorded specifications must match the plan and reviewed witnesses. For shared paths, the independent review receipt carries `head`, the sorted `captureScopeDigests` set from the marker's `captureScopeDigest` and any `additionalCaptures.scopeDigests`, and `witnesses` mapping each shared path to its selected specifications.

## What the request attests

- Criteria come from Linear through `brief.ts` (`readBatchBrief`); there is no offline criteria file, because an assignment's revision, dependencies and source digests exist only on that read. An issue that links a design needs `--context`, the file `brief.ts --context` takes.
- The coordinator's acceptance is the approval `prepare` records: it adds `merge` to each assignment's consequential actions and re-digests the assignment.
- The evidence is one green `main.yml` run on the head, bound by an evidence identity. Every criterion of every member maps to the same provider obligation, the job `Root checks, scripts tests, audit` (the job with no `needs`, so its runner is assigned first). No criterion has a test of its own; a criterion's own proof stays in the worker's report.
- A completed, authenticated `workflow_dispatch` `main.yml` receipt can satisfy the full-run evidence while an _unpinned_ pull-request workflow for that same head is still in flight. Its receipt must name every full-workflow prerequisite as successful and its checked tree must be the request's integration tree; a pinned pull-request run, a known failed duplicate job, or a changed workflow, affected-test selection, root package, or Turbo contract still gates delivery.
- Members are tracked and closed on delivery by default; `--no-track`, `--no-close` and `--leave-open <ID>` change that.

## Why `prepare` dispatches before it writes

The file's digest covers the run id and the runner name, which exist only after a dispatch (a runner name belongs to a job and is empty until the job starts), while the batch plan digest and the request key do not. So `prepare` computes the plan digest and the identity, dispatches through `targeted-run.ts --verification-request --verification-plan --verification-base`, polls up to `--wait-minutes` for the run and its runner, then writes the file and the approval. Before dispatching it saves the members it built (`<operation>.pending.json`), so a retry never reads Linear again: the request key covers each issue's revision, and a new key would dispatch a second run and cancel the first.

A dispatch checks out the branch head, so the request's integration tree is the head's tree, and `deliver.ts` compares it with `git merge-tree --write-tree <base> <head>`: the branch must contain the base at `prepare`. After `main` moves, the attested base and tree stay the request's, and the moved-base rule above decides the landing.

## Dead ends and cautions

- Dispatch nothing else on the branch after `prepare`: a newer dispatch on a ref cancels the bound run.
- A red or cancelled bound run cannot be replaced for the same head, because a second run with the same key is ambiguous. Push a new head and prepare again.
- `ci-evidence-run.ts` sends the same inputs through the provider's `dispatch`; use it or `prepare` for a head, never both.
- The approval is written once per operation (`delivery:<branch>:<head prefix>`); a request that differs from an approved one needs a new head.

## The report ledger

Neither `deliver.ts` nor `landing-evidence.ts` reads the report ledger (`report.ts write`, `documentation/criteria-ledger/`); the worker's stop hook and `deliver-issue.js` do. A brief written before `Brief version:` existed gets one by running `brief.ts` again for the same issues with the same flags: the version hashes each issue's current `updatedAt` and description, so write the report only when those are what the worker read. The ledger is a file in the worktree, so committing it makes a new head: commit it before `prepare`.
