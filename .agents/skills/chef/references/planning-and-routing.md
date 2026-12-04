# Planning and routing

Read this when writing the package table, sizing or batching work, choosing a model, or escalating a failing package.

## Work packages

Each package has a stable identifier, a binary outcome, the files or interfaces it may change, its dependencies with the evidence that releases each one, its batch, its model and effort with a reason, and its verification commands. Build an acyclic dependency graph and name the critical path. An implementation merge does not satisfy a publication edge: the published artifact releases adoption. Close each issue as its own gates pass, even while another batch is unfinished.

For a new Linear issue, use the `create-task` shape, write it with `bun scripts/chef/linear.ts create --team <KEY> --title <t> --file <md> --label <name>`, which refuses a duplicate title, and run `bun scripts/groom/groom.ts --issue <ID>` to check it against the Definition of Ready in [the Linear policy](linear-policy.md). Reuse an existing issue instead of cloning it into a worker ticket.

## Design programmes

Work built from an agreed design (a Claude Design canvas, its boards, and its index rows) treats each row as a requirement.

- Save the canvas index board (`project/Main.dc.html`, read with the Artifact tool) under `tmp/chef/design/<canvas id>/` and run `bun scripts/chef/design-ledger.ts --index <file> --canvas <id>` before dispatch. Every row is a criterion in exactly the issue that builds it, or deferred on an issue with a reason (`Deferred: 19b, because …`). Exit 1 blocks dispatch; fix the issues, not the ledger.
- Choose the closeout's source before the first dispatch, while the owner can still decide it (COR-2912). Record the approved export on one programme issue with `design-ledger.ts --canvas <id> --record <ID> --revision <canvas version> --approved <who, when> --index <file>`. When the canvas cannot be exported, record the agreed fallback with `--from-issues` instead of `--index`: it keeps each row's owning issues, criteria and deferral text, and cannot show a row no issue names. A revision is written once; a changed index takes a new revision. The record is a Linear comment, never a repository file.
- Run it again after every split or revision that moves rows.
- `brief.ts` carries the rows; the worker runs no capture and returns the rows and screens it changed, and the coordinator obtains each row's verdict ([acceptance](review-and-deliver.md#accepting-a-submission)).
- Close the programme only after `design-ledger.ts --canvas <id> --source <ID>`, which reads the recorded source and says which kind it is, exits 0 and a full drift audit of the canvas against the shipped interface (the `design-review` skill) leaves no unexplained miss.

## Sizing and splitting

Size work by area, not by issue (owner decision, 2026-11-10). Tokens per changed line fall as a unit grows, from about 66K under 300 lines to 8K over 3,000, because a worker's fixed cost is reading its context. Cluster the issues of one area under one worker as a [batch](#batching), target 500 to 2,000 changed lines per unit, and never split below about 300 lines. `focused-checks.ts` warns above 3,000 changed lines outside tests or 60 files.

Search for existing coverage before dispatch, and before dispatching a repair of a red `main`: `git log origin/main --oneline --grep=<issue id>` and for the failing test path, `git branch -r`, `gh pr list --search` for the issue id and the failing test name, and a Linear search, all against the exact base SHA. Covered work is not dispatched; a repair names the COR issue it claims. Estimate each issue's size before dispatch: call sites per removed or renamed member, and test files touched. Over about 60 call sites or about 40 test files, split it into a core and design stage and a mechanical stage (the codemod and per-call-site sweep), with a handoff file from the start so the second worker begins from the first's decisions; the 300-line floor wins over this split.

## Batching

Batching is the default (owner decision, 2026-11-16): one worker, one branch, consecutive issues in one area, one CI run ([mechanics](../../../../documentation/repository/test-lanes-and-checks.md#batching)). A single issue is the exception.

Batch work that shares one repository, a cohesive change, and a delivery boundary. Split cross-repository work and independently released artifacts, serialize overlapping files, and give concurrent edits separate worktrees.

## Models and effort

On Claude Code, Sonnet 5.5 implements (effort `high`), Opus 5.5 coordinates and is the primary reviewer (`xhigh`), Haiku 5.5 does bounded lookups and mechanically checkable volume (`low`), and Fable 5.1 is escalation only (`high`). Haiku never implements, under any coordinator. On Codex the starting selections are:

| Work | Codex selection |
| --- | --- |
| Bounded lookup, inventory, deterministic verification | `gpt-6-luna`, low effort |
| Clear implementation with known interfaces and tests | `chef-worker` / `gpt-6.1-terra`, medium effort |
| Broader investigation or integration | `gpt-6.2-sol`, medium effort |
| Architecture, concurrency, security, final high-risk review | a relevant specialist or `gpt-6.2-astra`, high effort |

The Workshop Booking model study (2026-12-01; one run per pairing on a new application, graded on one rubric) is the evidence for these pairings, and one run per pairing makes it a pilot:

- A strong coordinator is cheap and the implementer sets the bill. Opus coordinating a Sonnet implementer scored highest of the Claude pairings; the Opus coordinator was $3–4 of each run. Sonnet coordinating an Opus implementer scored about the same and cost 55% more, which is why an Opus or Fable implementer needs a recorded reason.
- A weak implementer under a strong coordinator costs more, not less. Opus coordinating Haiku scored lowest of the Claude runs, cost nearly four times a solo Haiku run, and took 123 minutes, because every correction round re-paid the coordinator's context. On Codex, Luna implementing under Sol or Terra also scored below Sol or Terra working alone, at equal or higher cost. Keep Luna and Haiku to lookups and deterministic checks.
- A cheap model's behavior can outrun its proof. Solo Haiku scored within a point of solo Sonnet, but graders proved 31 of its passed rows with their own checks, and it committed no screenshots. Chef accepts on the worker's evidence without reading the diff, so evidence delivery decides the routing, not behavior alone.
- Every run used `medium` effort and the Sonnet and Opus pairings still scored 96–100. Chef's `high` and `xhigh` defaults are untested against `medium`; compare tokens per merged change before changing them.

Fable is for a one-way door (a persisted format, wire protocol, authorization rule, or published surface), irreducible ambiguity, or a defect that survived two corrections. An implementer on Opus or Fable records its reason in the note at dispatch. On Claude Code pass `model` and `effort` on every dispatch, because defaults differ by model; on Codex pass `model` and `reasoning_effort`. A fixed role definition overrides both, and a dispatch result is not proof of what ran. Every candidate gets the `stickler` contract check; the lock and concurrency infrastructure and one-way doors also get Codex on a pull request.

## Escalation

Escalate only the failing package. After two unsuccessful attempts at the same defect or acceptance criterion, stop patching, inspect the failure against a control, and reassess the causal model before another correction. The count belongs to the defect across agents and follow-ups, and a regression a correction introduces in the same module counts as another attempt. After the second, hand the class to the escalation tier for a design pass over the whole outcome space. A missing credential, owner, or external artifact needs that dependency resolved, not a larger model.

Concurrency, replay, retry, and state-machine work (finish reasons, run or settlement lifecycle, parks and suspends, recovery, shutdown, retries) and work on authorization or revocation after an `await`, claim and reservation ledgers, token and grant stores, or storage adapters (platform limits, write-then-read rollback) needs an outcome matrix in the charter before dispatch: every input or failure crossed with every exit, each with its required result, written into the acceptance criteria and turned into a table-driven test that is red first, with one interleaving regression test per `await` or IO gap. A change that replaces a Bun or third-party API or adds a parser also carries a behavior-parity matrix and a malformed-input matrix (truncated, unclosed, nested, contradictory) as red-first tests, prefers a vetted library over a hand parser, and fails closed on malformed input, never as empty or success. Every row carries the behavior on `main` today, from a test run or probe, and a row that changes it cites its source: an issue line, a dated revision, or a COR decision found by searching COR. A matrix written from the spec alone invents requirements. An escalation charter never includes merging `main`, resolving conflicts, or running `bun run check`; a cheaper tier does that after the design lands.
