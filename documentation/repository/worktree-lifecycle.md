# Worktree lifecycle

Worktrunk creates and removes the worktrees people and chef make, Pueue owns the long-lived processes a worktree starts, and disposable Sprites run the heavy stages. This page covers how those pieces fit together. Each script's header has the exact contract.

## Creating a worktree

| Who creates it | How |
| --- | --- |
| A person at the terminal | `wt switch --create <branch> --base origin/main`. The `pre-start` hook in `.config/wt.toml` runs `bun scripts/worktree/bootstrap.ts`, which checks the checkout is this repository and runs `bun install --frozen-lockfile`. The checkout is installed when `wt` returns. No server is started. |
| Chef | `bun scripts/chef/worktree.ts create` creates the worktree through `wt` and installs into its log. |
| Claude Code (`--worktree`, `isolation: worktree`) and Codex | Each creates its own worktrees. Run `bun install --frozen-lockfile` first. |

Worktrunk refuses unapproved project hooks when it has no terminal to ask on. Approving them is the owner's decision, made once per machine with `wt config approvals add`, and again whenever a hook command in `.config/wt.toml` changes. Automation therefore never passes `--yes`. It runs `wt` with `--no-hooks` and the same steps itself (`scripts/worktree/lifecycle.ts`). When `wt` is not installed, it falls back to `git worktree`.

Claude Code is not routed through Worktrunk, and the reason is a measured regression. Claude Code 2.1.345 offers a `WorktreeCreate` hook that replaces its own `git worktree add`. Without the hook, Claude Code removes a finished subagent's clean worktree and its branch. With the hook in place, it left the worktree behind and never called `WorktreeRemove`. Every isolated subagent would then leave an installed checkout on disk.

## Running a development host

`bun scripts/worktree/dev.ts start [--wait]` adds the root `bun run dev` to the `corvidae-dev` Pueue group. The task's label comes from the checkout's canonical path. A host is started only on request: most agent worktrees need tests, not a server.

The script never picks a port. A linked worktree's Interborough supervisor already gives the host its own home and a free port, and records the address it bound in `instance.json` (see [the Interborough worktree instructions](../../applications/interborough/README.md#a-linked-worktree-runs-its-own-interborough)). `status` reads that record, so `status --json` is the one place to ask "what is this checkout's URL?".

`stop` signals only a task whose label and working directory both match this checkout:

1. It sends the task SIGTERM, which the supervisor forwards to its host.
2. After 15 seconds, Pueue's kill follows.
3. Then the supervisor's own `cleanup` runs. It retires the process groups that a killed supervisor leaves, each one verified against its lease.

With no such task, `stop` signals nothing. It succeeds when no host answers. Otherwise it names the host and refuses. So removing a worktree never ends a host someone started by hand, and never needs Pueue's daemon.

`start` and `stop` share a per-checkout lock (`tmp/worktree-dev.lock`), so two callers cannot both add a task.

## Removing a worktree

- **A person at the terminal:** `wt remove <branch>`. The `pre-remove` hook runs `dev.ts stop` and aborts the removal if it refuses.
- **Chef:** `scripts/chef/worktree.ts remove` and `stale --remove` keep their delivery, cleanliness and process checks. Once nothing else refuses, they stop the host, remove the worktree through `wt`, and delete the branch themselves.
- **Backstop:** `~/.local/bin/agent-disk-sweep` removes the worktrees no remover reached.

## Pueue

- **No limit on parallel tasks.** Each kind of task has its own group, set to `parallel 0`, which means unlimited. Pueue's `default` group runs one task at a time, so a second checkout's host queued there would wait forever behind the first. Nothing here waits for a slot. The owner removed host admission control ("rip it all out", 2026-11-29).
- **Ownership is label plus working directory.** A label can be reused by hand, and one directory holds every kind of task.
- **Credentials are kept out of Pueue's state.** Pueue stores the environment of `pueue add` in its state file and prints it in `pueue status --json`. So the scripts unset variables named like credentials (`*_KEY`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*CREDENTIAL*`) before adding a task.
- **Read results with `bun scripts/worktree/pueue.ts result <id>`.** It exits with the task's own code. `pueue wait` exits 0 even when the task failed.

## Sprites

Heavy stages run on disposable Sprites ([test lanes](test-lanes-and-checks.md)). A Sprite clones a pushed commit, so it needs neither Worktrunk nor a local server.

The one link is the local wait. `bun scripts/sprite-lane.ts --background …` queues the run as a Pueue task in the `corvidae-sprite` group, pinned to the commit it resolves when queued. A session that restarts during the hours a run takes can still `pueue follow` it and read its result. A background run leaves out `TURBO_TOKEN` along with the other credentials, so it does not use the remote cache.

## Portless

Corvidae does not use Portless. Interborough serves loopback over `http`, has no sign-in, and gives each worktree its own home and port. A named HTTPS origin would therefore mean widening the host's `Host` guard for no behavior anyone tests.

Revisit this when Interborough gains sign-in, cookies tied to a host, passkeys, or a development origin other than loopback.
