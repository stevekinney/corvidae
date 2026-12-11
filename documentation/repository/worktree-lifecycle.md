# Worktree lifecycle

Worktrunk creates and removes Corvidae's worktrees, Pueue owns the long-lived processes a worktree starts, and disposable Sprites run the heavy stages. This page covers how those pieces fit together and why. Each script's header has the exact contract.

## Creating a worktree

Every route to a new worktree ends in the same bootstrap, `bun scripts/worktree/bootstrap.ts`. It checks that the checkout is this repository, then runs `bun install --frozen-lockfile`. It starts no server and copies nothing from another checkout.

| Who creates it | How |
| --- | --- |
| A person at the terminal | `wt switch --create <branch> --base origin/main`. The `pre-start` hook in `.config/wt.toml` runs the bootstrap before `wt` returns. |
| Claude Code (`--worktree`, `isolation: worktree`, background sessions) | The `WorktreeCreate` hook in `.claude/settings.json` runs `scripts/worktree/lifecycle.ts claude-create`. It fetches `origin/main`, creates `<main checkout>/.claude/worktrees/<name>` on `worktree-<name>`, and runs the bootstrap. |
| Chef | `bun scripts/chef/worktree.ts create`, which creates through `wt` and installs into its log. |
| Codex's managed Worktree mode | Codex creates the worktree itself. Codex has no worktree hook, so run the bootstrap there by hand. |

Worktrunk refuses unapproved project hooks when it has no terminal to ask on. Approving them is the owner's decision, made once per machine with `wt config approvals add`, and again whenever a hook command in `.config/wt.toml` changes. Automation therefore never passes `--yes`. It runs `wt` with `--no-hooks` and calls the same scripts itself.

When `wt` is not installed, the scripts fall back to `git worktree` and say so.

The `WorktreeCreate` hook receives only a name, and the hook replaces Claude Code's own `git worktree add`. That has two consequences. Claude Code's `worktree.baseRef` and `.worktreeinclude` no longer apply. And a failed bootstrap still returns the path, so a missing install never stops every isolated subagent.

The desktop app's own worktree sessions (`~/.agent-worktrees/claude/…`) have not been shown to use the hook, so run the bootstrap there if `node_modules` is missing.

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

| Who removes it | How |
| --- | --- |
| A person at the terminal | `wt remove <branch>`. The `pre-remove` hook runs `dev.ts stop` and aborts the removal if it refuses. |
| Claude Code | The `WorktreeRemove` hook stops the host, then runs `wt remove`. That refuses a dirty worktree, and deletes the branch only if it is merged. |
| Chef | `scripts/chef/worktree.ts remove` and `stale --remove` keep their delivery, cleanliness and process checks. They stop the host once nothing else refuses, then remove through `wt` and delete the branch themselves. |

`~/.local/bin/agent-disk-sweep` stays as the backstop for worktrees no remover reached.

## Pueue

- **No limit on parallel tasks.** Each kind of task has its own group, set to `parallel 0`, which means unlimited. Pueue's `default` group runs one task at a time, so a second checkout's host queued there would wait forever behind the first. Nothing here waits for a slot. The owner removed host admission control ("rip it all out", 2026-11-29), and Pueue does not bring it back.
- **Ownership is label plus working directory.** A label can be reused by hand, and one directory holds every kind of task.
- **Credentials are kept out of Pueue's state.** Pueue stores the environment of `pueue add` in its state file and prints it in `pueue status --json`. So the scripts unset variables whose names look like credentials before adding a task (`secretNames`). A task that needs such a variable must get it another way.
- **Read results with `bun scripts/worktree/pueue.ts result <id>`.** It exits with the task's own code. `pueue wait` exits 0 even when the task failed.

## Sprites

Heavy stages run on disposable Sprites ([test lanes](test-lanes-and-checks.md)). A Sprite clones a pushed commit, so it needs neither Worktrunk nor a local server.

The one link is the local wait. `bun scripts/sprite-lane.ts --background …` queues the run as a Pueue task in the `corvidae-sprite` group, pinned to the commit it resolves when queued. A session that restarts during the hours a run takes can still `pueue follow` it and read its result. A background run leaves out `TURBO_TOKEN` along with the other credentials, so it does not use the remote cache.

## Why not Portless

Portless gives each checkout a named HTTPS origin. Narrowleaf needed one because its production origin uses `__Host-` cookies and passkeys bound to the request host, and plain loopback hides bugs in both. Interborough has neither: v1 is single-user, serves loopback over `http`, and has no sign-in. Each worktree's host already has its own home and port, which also separates browser storage by origin.

Adding Portless would mean widening Interborough's Host guard (`request-guard.ts`) on an unauthenticated host, running a shared proxy daemon, and a one-time `sudo` to trust its certificate. All of that would buy only a readable hostname.

Reopen this decision when any of these happens:

- Interborough gains sign-in, host-bound cookies or passkeys.
- It gets a development origin other than loopback.
- Telling checkouts apart from their URL costs more than showing the branch in the page would.
