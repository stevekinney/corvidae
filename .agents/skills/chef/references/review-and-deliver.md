# Review and deliver

Use for review, [independent delivery](../../../../documentation/repository/delivery-requests.md#release-ready-work-independently), and failed gates.

## Review

Every stable candidate gets the read-only `stickler` contract check (`.claude/agents/stickler.md` as the Claude Code `subagent_type`, `.codex/agents/stickler.toml` on Codex): the brief's issue sections are its contract and `git diff <starting base>...<head>` its range. It answers "Conforms to the contract" or "N departures"; each departure goes to one correction request, and an unverifiable criterion goes to you. The P-COR-128 trial is why: it caught a stand-in self-test and vacuous criterion tests the code reviewer approved. Keep one implementation owner and one reviewer through a correction cycle.

- Stickler is not a bug hunt. A product concurrency change or a one-way door (a persisted format, a wire protocol, an authorization rule, a published surface) takes the pull-request route, so Codex reviews it, and you add [the defect classes](defect-classes.md) to stickler's contract as constraints; the worker's charter already self-checks every class. For a wrapper, adapter, or delegation change, name each property of the wrapped object (approval policy, idempotency, gating, identity, context binding) as a constraint.
- Read the cited code yourself before a finding becomes a correction request or reaches the owner: open each cited file and line at the reviewed head. Reviewers, stickler, and review bots over-report in three ways: behavior that is by design or settled by a linked issue or decision document, a real defect cited at the wrong file or line, and one defect reported by several reviewers. Decline the first with its source, correct the location of the second, and merge the third into one request. A correction brief cites only locations you opened.
- A change to Interborough's interface or Cinder also carries the `design-reviewer` verdict AGENTS.md "Workflow" requires, which you obtain below; it sits beside the correctness review and replaces none of it.

## Accepting a submission

A `ready-for-review` return is accepted only after `bun scripts/chef/leftovers.ts` is clean. Kill only processes you can attribute to this run by recorded PID. Acceptance authorizes delivery; a correction request is not acceptance, and a corrected head returns as a new `ready-for-review`.

- Every acceptance criterion has one status (Implemented, Verified, Failed, Blocked, Not verified). A Failed one goes back as a correction, and an Implemented one needs its check run first.
- An issue that names design rows: the worker runs no capture; it returns `ready-for-review` naming the rows it implemented and the screens it changed. You run `bun scripts/design-review-capture.ts` (in `applications/interborough`, one capture at a time) and get one `row-id | verdict | evidence` line per row from the read-only `design-reviewer`. Only `matches`, or a `deferred` the issue records with a reason, passes; an `unverified` or failing row goes back as a correction. A departure from a board is a defect, never style. A recorded verdict makes a head _ready for delivery_, never shipped: after `deliver.ts` lands it, run `bun scripts/chef/design-delivery.ts apply --head <sha> --ticket <COR-n> --merge-commit <sha> --state-directory <dir>`, which records the `main` revision only when it is reachable from `origin/main` and merging the head onto its first parent gives its tree (COR-2911), and cite `design-delivery.ts report --candidates <file> --state-directory <dir>` in a design audit so no candidate is called matching while it is unmerged.
- A filtered gate speaks only for the workspaces it names; require evidence for every repository-level gate the change can reach. A green result can be a false witness (a replayed cache, an assertion whose subject no longer renders): assert on a captured exit status, and say whether it was a fresh run or a replay.
- If a worker crosses its authority boundary, stop it, inspect the actual effects, and record the incident before recovery.

## Delivery requests

`delivery-request.ts prepare` writes the request `deliver.ts` lands from, records your approval, and dispatches its one bound run; `check` dry-runs landing's verification. Details, dead ends and the report ledger: [delivery requests](../../../../documentation/repository/delivery-requests.md).

The acceptance freeze compares the accepted source, criteria, dependencies, plan, authority, and candidate identity. A Linear progress comment changes only its general activity timestamp, so retrying the same candidate reuses the original frozen members, immutable preflight, and bound run. Keep the prior request file and exact head. A changed criterion, source digest, blocker, claim, base, head, authority, or verification policy needs a fresh candidate and request.

`check` refuses a run that lost a job, and stays that strict. When a control shows `main` lost the same job in the same window (P-COR-128: a runner VM shut down in `Tests (interborough ui)`), record the job, its annotation and the `main` run in the note and a pull-request body, then deliver that pull request with `gh pr merge --squash` once its other checks pass.

## Exit codes

`bun scripts/chef/deliver.ts` exits 0 when done, 1 at a named step, 2 on bad usage; steps: `merge-gate.ts`, `direct-merge.ts`, `delivery-closeout.ts`. The skill covers `threads`, `conflict`, `revert`, `guards`, `head`, and `merge`. The rest:

- `mergeable`: GitHub's mergeability stayed `UNKNOWN`; launch it again shortly.
- `issue`: merged, but a Linear write failed for the named issue; repair it with `bun scripts/chef/linear.ts comment <ID> --file <md>` or `bun scripts/chef/linear.ts state <ID> Done`, and do not relaunch.
- A delivery removes its worktree or prints `worktree kept: <why>`; close batches and runs with `bun scripts/chef/closeout-sweep.ts`.

A red `main` is a warning (`mainHealthWarning`), never a refusal. A moved base needs no new evidence run; only a `conflict` refuses it.

## Triaging a failed gate

[Isolate browser failures](../../../../documentation/repository/test-lanes-and-checks.md#scoping-and-reusing-evidence) first. Run `bun scripts/chef/gate-run.ts triage <log> --base <sha>` first, where `<sha>` is the `main` revision before the merges under test. It maps each failed task to the changes that touched its workspace, or reports it as pre-existing; route a mapped failure to that change's owner as a fix forward.

For anything ambiguous (a task several changes touched, a failure in a file none of them changed, a load-sensitive test), run `bun scripts/chef/gate-run.ts control --candidate <dir> --base <dir> --command <shell>` under the same load. Candidate fails and base passes: the candidate caused it. Both fail the same way: it is pre-existing and gets its own issue. Inconclusive: widen the control. Never rerun a gate until it passes in place of a control.

Review the handoff before discretionary CI. Run `bun scripts/chef/targeted-run.ts --dry-run --json` on the candidate and follow the [dispatch decision procedure](../../../../documentation/repository/test-lanes-and-checks.md#discretionary-dispatch). Record the decision and run ID with the handoff.

## Saved check results

A completed `bun scripts/chef/focused-checks.ts` saves its result under the checkout's git-ignored `tmp/chef/focused-checks/<commit>.json` (COR-2972), whether or not anyone kept its output; an attempt in flight leaves `<commit>.running.json`, which names its pid. Before you authorize a repeat run, or run one yourself, read `bun scripts/chef/focused-checks.ts --saved-result [--head <full SHA>]` in the worker's worktree. Exit 0 is a clean pass at exactly that commit; exit 1 prints one of `failed` (with the failed steps), `running`, `interrupted`, `unclean`, `mismatch`, `unreadable` or `none`. Only `none` and `interrupted` justify a new run: a `running` attempt is waited on, and a `failed` one goes back as a correction. A lost command output never needs a rerun to be recovered.

Never wait on a check with `pgrep -f "<its command>"`: `pgrep -f` reads whole command lines, and the shell running your wait loop carries that same string, so it matches itself and polls for days after the check ended (COR-2936; `scripts/agent-process-audit.ts` reports such a shell as a self-matching wait loop). Wait on a completion handle that outlives the process instead. Start the check detached with its streams and exit code in your scratch directory, for example `(bun scripts/chef/focused-checks.ts --json > "$S/checks.json" 2> "$S/checks.log"; echo $? > "$S/checks.exit") &`, record the pid, and treat `"$S/checks.exit"` as the receipt: a waiter is `until [ -s "$S/checks.exit" ]; do sleep 20; done`, which names nothing it could match. Prefer a background command whose completion notifies you, so no loop exists. A lost waiter is recovered, never duplicated: read `bun scripts/chef/focused-checks.ts --saved-result` for the commit (it also covers a run whose `checks.exit` was never written), and start another run only when it reports `none` or `interrupted`.

## Recover from on-demand Git objects

On macOS a loose object under the main checkout's `.git/objects` can be marked `dataless` (on-demand storage, COR-2939). A read of it stalls in `mmap` with no network operation, and every linked worktree shares that store, so `git show`, `git status` and `land-queue.ts` all hang. `worktree.ts create` warns when such an object exists and refuses to start when its bounded object read does not return, and `land-queue.ts` fails a blocked local read after `OBJECT_READ_DEADLINE_MILLISECONDS` naming the step and the full candidate SHA; its saved result under `tmp/chef/focused-checks/` is untouched, so read it with `focused-checks.ts --saved-result` before anything is rerun.

Recover into a separately hydrated clone, which keeps tracked work and leaves everything else behind (`recoverIntoHydratedClone` in `scripts/chef/candidate-preflight.ts` runs exactly these commands):

- `git clone --no-hardlinks <remote> <clone>`: a store of its own, fetched from the remote.
- `git checkout -b <branch> <base>` in the clone, where `<base>` is the commit the candidate was taken from.
- `git diff --binary --full-index <base> --` in the damaged worktree, piped to `git apply --index --binary` in the clone: every tracked change since `<base>`, committed or not, and nothing else. `.env*`, `node_modules/`, untracked and ignored files never travel, and no other worktree is touched.
- `git status --porcelain` in the clone lists exactly the tracked changed files; compare it with the damaged worktree's `git diff --name-only <base>` before continuing there.

## Preflights

Before every correction dispatch or delivery, read `gh pr view <number> --json state,headRefOid,mergedAt,url` for a pull request, `bun scripts/chef/linear.ts read <ID> --json`, and the worktree's `git status --porcelain` and `git rev-parse HEAD`, and compare them with the note. If the change merged, the issue closed, or the head moved, stop the stale dispatch and reconcile. Read threads with `bun scripts/chef/review-threads.ts list --pr <number>` and a gate verdict with `bun scripts/chef/gate-run.ts read <log> --json`.

Move an issue to Done only when its boundary is proven (publication, deployment, and adoption verified against the real artifact), with the comment shapes and read-back rule in [the Linear policy](linear-policy.md). Close a requested project only when every required child passes, never when only some of its issues were requested.
