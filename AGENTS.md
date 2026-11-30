# Project guidance

Corvidae is a public, pre-release Bun and Turborepo workspace. Libraries are private workspace source packages; applications own their executable toolchains. Corvidae's GitHub Actions run its checks and may release applications from its own GitHub Releases. Keep Git-hook installation out of the workspace; the checked-in Claude Code hooks run inside agent sessions.

The private `stevekinney/corvidae-mirror` repository owns source transforms for public package mirrors. The ignore command in `applications/playground/vercel.json` builds only when a change can affect the site.

See `documentation/repository/` for mechanics and history and `.agents/skills/chef/references/` for coordination.

## Workflow

- Inspect the workspace and nearby conventions before changing code. Start each new delivery branch from fetched `origin/main`. Plan non-trivial work and add a regression test for every defect.
- Run the focused command while working and the focused checks once the change is complete (see **Gate on local checks**). Treat warnings, console errors, and failed checks as defects.
- Treat file length as review guidance. Enforce cyclomatic complexity of at most 100, or 300 under `scripts/`. Keep repository tooling in its owning workspace's `scripts/` directory. Restructure only for a concrete ownership, duplication, or correctness benefit, and prefer platform and Bun primitives over new abstractions or dependencies. Keep correctness, types, tests, and builds enforced.
- Add no compatibility, migration, shim, adapter, or re-export layer while pre-release unless the requirement demands one.
- Never separate pieces of copy with a middle dot (U+00B7) in the directories `lint:root` scans.
- A pull request is optional (owner decision, 2026-11-11). By default the worker pushes its branch, and the coordinator verifies it and squash-merges it into `main` with a message that names its issue without a closing keyword. Open a pull request (label it `ci` for CI) where pre-merge CI or a reviewer reading the diff earns its keep: the lock and concurrency infrastructure, CI workflows, and one-way doors ([delivery](.agents/skills/chef/references/coordination.md#run-the-team)).
- For routine changes, the pull request and CI are the delivery record. Use Chef for coordinated batches or required sign-off.
- Update a branch from `main` only with a real merge (`git fetch origin main && git merge FETCH_HEAD`): never `git reset --soft` onto a newer `main`, never `-s ours` or `-X ours`, and never restore a whole tree from an older commit. Before every push, run the revert check in `charterRules` (`scripts/chef/brief.ts`); a file you did not mean to change means your tree is stale.
- A change to Interborough's interface (`applications/interborough/src/{app,routes,views,styles}`) or to component source (`components/*/src`) needs a design review before it is ready: capture its screens with `bun scripts/design-review-capture.ts` (in `applications/interborough`) and get a verdict from the read-only `design-reviewer` agent under the `design-review` skill (`.agents/skills/design-review`). A finding a Cinder component, default, or token can carry lands in Cinder, never in the page. Verify the changed behavior through its real app entry point on the candidate, with its shared prerequisites present. An interface change lands when its exact-head comparison shows no regression against `main` and every design row is `matches` or `deferred`. The owner decision of 2026-11-29 replaced the coverage ledger and the project waiver.
- An agreed design is a requirement: work built from a design canvas carries each design row it implements as a binary acceptance criterion naming its board, or defers the row on the issue with a reason. `scripts/chef/design-ledger.ts` checks the mapping ([design programmes](.agents/skills/chef/references/planning-and-routing.md#design-programmes)).

## Review guidelines

This software is pre-1.0 and still being prototyped: spend review effort where a mistake is expensive to undo, and keep everything else simple. These rules bind human reviewers, review bots, and the agents answering them; `.github/copilot-instructions.md` is the short form, and [review and parallel-run history](documentation/repository/review-and-parallel-run-history.md) holds examples and history.

- Sort by reversibility. A _two-way door_ is internal code or a private source package a later change can cheaply alter; it gets a comment only for a concrete failure under a supported configuration, naming the inputs or interleaving and the wrong durable result. A _one-way door_ is a persisted format or schema, a wire protocol, an exported surface the mirrors publish, or a published spec; review it closely.
- Review the diff, not the repository. Behavior already on `main`, merged dependency branches, and anything a linked COR issue or decision document specifies are out of scope: cite the document and stop. On a re-review, comment only on lines changed since, and never re-raise an answered thread unless the new commits changed whether it can happen. One comment per defect class.
- Check Linear before posting a finding: read the linked COR issues and search the COR backlog, across projects, judging matches by scope, status, criteria, and decisions, never by title. Cite a ticket that already captures a suggestion instead of duplicating it; a ticket never excuses a concrete blocker this diff introduces. If Linear is unavailable, say the overlap check could not be completed, and do not block solely on that lookup.
- Accept breaking changes during pre-release: request no compatibility, deprecation period, or wrapper; update in-repository callers. Persisted data, wire protocols, and published contracts still get one-way-door scrutiny.
- What the bots catch well, and should keep flagging: fields or parts dropped across an adapter, projection, or wire mapping; state written or exposed before its durable commit, or a post-commit failure swallowed with no repair; check-then-act without a fence on the state it read; cleanup or settlement bound to a stale generation, incarnation, or round; a retry or replay that performs a different operation than its receipt records; missing authorization on a new route or lookup; unvalidated input at an exported boundary; caller-owned input read after the first `await` without a snapshot; a published spec or schema contradicting its own text.
- Find root causes: fix a recurring class once with a regression test, lint rule, or type constraint, or decline it as a one-off. A later round that surfaces another instance of an earlier round's class means the causal model was wrong; reassess and add a guard.
- Block on demonstrated correctness risks: a supported input or reachable interleaving, the wrong result, and its consequence. Touching a one-way door is not itself a blocker. Style, naming, optional refactoring, contrived edge cases, and speculative hardening do not block; omit nitpicks. A departure from an agreed design the issue names blocks like a defect.
- Answer every thread before merge: fixed (name the commit), declined (one-line reason), or tracked (name the issue). An unanswered thread blocks the merge.
- Name one primary reviewer for the stable candidate. Preserve required independent reviews. Compare corrections with the last reviewed head and keep evidence that still applies. Cap review at three rounds. Fix every real finding in round one. Later rounds cover regressions, one-way doors, and changed lines. Push once per round after focused checks. Group all locations for one defect in one thread. Track remaining nonblocking work together.
- **Gate on local checks** ([mechanics](documentation/repository/test-lanes-and-checks.md#gate-tiers-and-main-ci)). The worker runs focused checks on what it changed with `bun scripts/chef/focused-checks.ts` for formatting, lint, and types. Local checks run only direct tests (owner decision, 2026-11-16). Use `--pull-request` for a routine pull request with `ci` and passing hosted root lint on the exact head. Otherwise run it locally. Root tooling, CI, and repository configuration changes keep local root lint. A test file that starts a process is named `*.integration.test.ts`. The coordinator approves discretionary CI after review. Use `bun scripts/chef/targeted-run.ts` for corrections and changes to a one-way door, lock or concurrency infrastructure, and root scripts or `turbo.json`; it dispatches `main.yml` when required. Delivery runs no gate and never merges `main` into the branch. A conflict goes back to the worker. A moved base alone needs no new evidence run (owner decision, 2026-11-21). The latest `main.yml` run is the health source. Red health is advisory; `--fixes-main` declares a repair.

## Workspace and dependencies

- `applications/*` holds deployable applications, `components/*` browser component libraries, `packages/*` other shared libraries, `configuration/*` repository configuration, `testing/*` verification tooling (only in libraries' `devDependencies`), and `plugins/*` Interborough plugins (`scripts/plugin-dependency-rules.ts`). Every workspace is named `@lostgradient/*` except `armorer` and `conversationalist`. The full rules are in [workspace layout](documentation/repository/workspace-layout.md).
- Internal dependencies use `workspace:*`; shared tool versions belong in the root Bun `catalog`, runtime dependencies in the workspace that imports them.
- Component source uses the shared browser TypeScript configuration and lint policy; keep Bun and Node APIs in tests or scripts.
- `configuration/typescript` exports `library.json`, `browser.json` and `component.json`; `base.json` is private.
- Shared libraries export TypeScript source that consumers compile at runtime; add no build step without a packaging need. A library another package type-checks against emits declarations with its `types` script, which consumers list under `references`.
- Use Bun commands only. `bun.lock` is authoritative; update it with `bun install`. Keep `typescript` explicit at the root.

## Release intent

The [npm library release](.github/workflows/cinder-npm-release.yml) workflow builds and tests tarballs at the dispatched commit and publishes those tarballs from protected `main` using npm trusted publishing. There is no `.changeset/` directory. Update `scripts/published-exports.json` by hand after release. Interborough builds from a pinned revision and verifies the installed artifact on each target before publishing.

## Turborepo

Mechanics: [Turborepo stage mechanics](documentation/repository/turborepo-stage-mechanics.md).

- Only applications have `build` tasks. Lint, test, and development tasks consume library source and never depend on library builds; `typecheck` depends only on its dependencies' `types` tasks.
- Declare an environment variable in `turbo.json` only when it changes the task's result; give tasks that write reusable artifacts outputs, and keep watchers and mutation tasks uncached. `scripts/task-cache.integration.test.ts` enforces the cache rules.
- Use `--filter` for focused work, or `bun run check` for what a change can reach (`bun scripts/affected-tests.ts --explain` says why). Coverage is a report (`bun run coverage`) that never fails on a floor (owner decision, 2026-11-10).
- The heavy root stages (`validate`, `lint`, `typecheck`, `build`, `release:check`, Playwright, `harden`) hold the host lock of `scripts/run-exclusively.ts`; every `bun test` takes slots from a host-wide pool (`scripts/bun-test-pool.ts`). The wrapper installs first. Run `bun run preflight` after manifest changes to install and check `node_modules` against `bun.lock`.
- `bun run validate` runs every workspace task except application builds; run `bun run build` when a change can affect a deployed application. Nothing is accepted as a rare failure (COR-1736).

## Worktrees and agents

- Each worktree is an isolated checkout; a fresh one runs `bun install --frozen-lockfile` first. Claude Code uses `claude --worktree <name>`; Codex its managed Worktree mode.
- Never copy `.env`, credentials, `node_modules`, caches, or other ignored state between worktrees.
- Preserve unrelated worktrees and branches; remove only a clean worktree this task created, once its branch is merged or retired. `bun run audit:processes` lists leftover processes; `--kill` stops orphans.
- Agents never run a bare `git stash` or `git stash pop`: the stash stack is shared by every worktree (`scripts/chef/stash-guard.ts`).

### Parallel runs

The coordinator's rules are in [coordination](.agents/skills/chef/references/coordination.md); every brief carries the worker's part.

- No host cap (owner decision, 2026-11-21): `scripts/host-sessions.ts` records each dispatch for `status`, the leases and the session fences, but never makes a dispatch wait or refuses one.
- Batch work, one CI run per batch (owner decision, 2026-11-16): one worker takes consecutive issues on one branch, commits once per issue, pushes once, and the batch gets one CI run, review and merge.
- Every implementation dispatch names the `chef-worker` agent type. A worker has no context ceiling: it works until its change is ready for review (owner decision, 2026-11-13).
- End a turn only on a state change: merged, blocked, needs a decision, or ready for review. Wait on a completion (a background command or a notification); never poll.
- An explicit owner instruction in the current scope outranks these process rules and their guards; a guard stops the worker and hands the case to the coordinator ([decisions](.agents/skills/chef/references/decisions.md#owner-instructions-outrank-process-rules)).

## Dev Container

`.devcontainer/` is a local development environment, not CI, in which `bun run validate` passes from a fresh checkout ([the dev container](documentation/repository/dev-container-suites.md)).

## Commands

```bash
bun install --frozen-lockfile
bun run dev
bun run check
bun run build
bun run coverage
bun run release:check
bun run format:check
bun run validate
bun run harden
bun run audit
```

Run quality commands explicitly. Details: [guards](documentation/repository/guards.md), [test lanes and checks](documentation/repository/test-lanes-and-checks.md).

- `bun run audit` tolerates an advisory only through an entry in `scripts/audit-exceptions.ts`; never add a bare `--ignore`.
- `bun run lint:guards` runs the `scripts/check-*.ts` text guards alone, without oxlint; `lint:root` calls it.
- A wall-clock or memory target is a `*.bench.ts` measurement; `scripts/check-wall-clock-assertions.ts` fails a `*.test.ts` that bounds a duration.
- Owner decision: tests that can flake under load stay out of the critical path. Everything `bun run check` and `bun run validate` run has one deadline, the awake-time hang guard (`HANG_GUARD_MILLISECONDS`, 120 seconds), never a performance bound; `scripts/bun-test.ts` passes it, so a `package.json` script never starts `bun test` itself. Wait with `waitUntil`, `awakeTurns`, or `quietFor`, never a sleep, a turn count, a wall-clock deadline, or a timer race ([load-sensitive deadlines](documentation/repository/guards.md#load-sensitive-deadlines)).
- Guard an inherited-key read with `Object.hasOwn`, a `Map`, or `Object.create(null)`; allowlists only shrink. `bun run release:check`, run before a release, checks documentation coverage, Markdown examples, and test durations.
- A test that does seconds of real work becomes fast or moves to a `*.slow.test.ts` file; a test file that starts a process is named `*.integration.test.ts`. Together they form the isolated lane, which `test` ignores and `test:slow` runs; it and Playwright run nightly.

Test tiers. The quick tier, `bun run check`, runs in-process tests only; the full tier is `bun run validate`; `bun run harden` runs the isolated lanes under load. A test that fails in the full tier or in `harden` is never rerun until green, retried, or allowlisted: compare it against the base with `bun scripts/chef/gate-run.ts control`, and file a flake's fix (the mechanism, never a longer deadline) as a COR issue ([test tiers](documentation/repository/test-lanes-and-checks.md#test-tiers-and-the-hardening-pass)).
