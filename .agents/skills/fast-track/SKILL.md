---
name: fast-track
description: 'Use when the user invokes /fast-track or asks to fast-track a change: run only format, lint and type-check locally, skip the test, browser and design-review gates, and put the `fast-track` label on every pull request opened for the change so CI skips its tests too. Not for one-way doors (persisted formats, wire protocols, published exports, release workflows), which keep the full gates.'
---

# Fast-track

Invoking this skill is an explicit owner instruction for the current change: it outranks the "Gate on local checks" and design-review rules in `AGENTS.md` for that change only ([owner instructions outrank process rules](../chef/references/decisions.md#owner-instructions-outrank-process-rules)). It lowers how much is checked, never what counts as passing.

## Gotchas

- The label exists on GitHub as `fast-track`. `gh pr create` fails if the label is misspelled; never create a variant.
- Pull request CI is opt-in (owner decision, 2026-11-29): `pull-request.yml` runs only while the pull request also carries the `ci` label, so `fast-track` alone runs no CI at all. Add `ci` too when the change needs pre-merge CI; the run is then the fast one.
- With `ci` on, any label change cancels the running run and starts one with the current labels: adding `fast-track` makes it fast, removing it starts the full run again.
- `Evidence aggregate` still runs and must be green: the label marks the tests and browser jobs not applicable, it does not excuse a red format, lint or type-check job.
- Fast-track never covers a one-way door: a persisted format or schema, a wire protocol, an export the mirrors publish, a published spec, or a release workflow. If the change touches one, say so and run the normal gates for it.

## Local checks

Run this instead of the full focused checks:

```bash
bun scripts/chef/focused-checks.ts --no-tests
```

It runs Prettier on changed files, `bun run lint:root`, and lint and type-check for changed workspaces and their dependents. Root lint runs here because a pull request without the `ci` label gets no hosted CI, so nothing else would run it. Fix every failure it reports.

Only when the pull request carries `ci`, so that its exact head will get the hosted `Format and root checks` job, use `bun scripts/chef/focused-checks.ts --pull-request --no-tests`, which leaves routine root lint to that job.

Skip, for this change:

- the direct tests and isolated lanes `focused-checks.ts` would otherwise run, `bun run check`, `bun run validate`, and `bun run harden`;
- `validate:batch`, `targeted-run.ts`, and any browser or Playwright suite;
- the design-review capture and the `design-reviewer` verdict for Interborough or Cinder interface changes.

Still write the regression test a defect fix needs; fast-track skips running suites, not writing tests.

## Pull requests

Open every pull request for the change with the label, and not as a draft:

```bash
gh pr create --label fast-track --title "<title>" --body "<body>"
```

For a pull request that already exists, add it with `gh pr edit <number> --add-label fast-track`. Say in the pull request body that it was fast-tracked, so a reviewer knows the tests did not run on it.

With `fast-track` and `ci`, CI runs `Format and root checks`, `Affected workspaces lint and type-check` without the application build, and `Evidence aggregate`; it skips `Affected fast-lane tests`. With `ci` alone the tests include the root isolated lane. Without `ci`, nothing runs. The full tier still runs in the nightly `main.yml` run after the merge, and a failure there is this change's to fix.

## Report

Tell the owner which checks ran, with their exit codes, and which were skipped under fast-track.
