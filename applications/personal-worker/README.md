# Personal Worker

`@lostgradient/personal-worker` provides the `corvidae-worker` command. This version is the foundation: it creates an isolated installation home and reports its status. It does not enroll with anything, start a Worker, install a service or use the network. It runs on macOS and Linux.

From the corvidae root, after `bun install --frozen-lockfile`:

```sh
./applications/personal-worker/src/main.ts init
./applications/personal-worker/src/main.ts status --json
```

Run the file itself, as above, rather than through `bun <path>`: its first line stops Bun caching the sources under `HOME`, which `bun <path>` would otherwise do, even for `help`.

## Commands

| Command   | What it does                                                | Changes files |
| --------- | ----------------------------------------------------------- | ------------- |
| `help`    | Shows the commands and flags. Also `--help` and `-h`.       | No            |
| `version` | Shows the version. Also `--version`.                        | No            |
| `init`    | Creates the installation, or reports the one already there. | First time    |
| `status`  | Reports the installation and whether its Worker is running. | No            |

`--home <path>` (or `--home=<path>`) chooses the installation home. `--json` applies only to `status`. The command never prompts and never reads standard input. Error messages go to standard error. They may name the home path, including one given by `--home` or `CORVIDAE_WORKER_HOME`, An unrecognized flag is named back when it is a single letter (`-x`) or a long flag of lowercase letters and hyphens (`--like-this`). A flag's value, a positional argument and a file's contents are never repeated.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. For `status`, installed with the Worker stopped or running. |
| 1 | `status` found no installation. |
| 2 | `status` found a stale instance guard: the process it names is gone. |
| 3 | Refused or failed: an unsafe or unreadable home, malformed or newer data, or a guard another process holds. |
| 64 | Usage error: an unknown command or flag, a missing value, or several default installations to choose from. |

## Choosing a home

The home is `--home`, otherwise `CORVIDAE_WORKER_HOME` (an empty value counts as unset), otherwise the one installation under `~/.corvidae/worker`. Each default installation has its own directory there, `~/.corvidae/worker/<installation-id>`. When that directory holds more than one installation the command never guesses: it exits 64 and asks for `--home <path>`.

`init` creates the home with mode `0700`, and refuses a home that is a symbolic link, is not a directory, or already holds anything but an installation. A home that was moved or copied is refused, because `installation.json` records where it is.

## `installation.json`

The file is written once, with mode `0600`, and never rewritten:

```json
{
  "version": 1,
  "installationId": "3f2b8c1e-9d4a-4e6b-8f0c-2a7d5e1b9c34",
  "createdAt": "2026-12-21T18:30:00.000Z",
  "home": "/home/example/.corvidae/worker/3f2b8c1e-9d4a-4e6b-8f0c-2a7d5e1b9c34"
}
```

It holds no secret. A secret, or a reference to one, belongs in a file of its own. Unknown fields, malformed values and newer versions are refused, and the file is left as it is.

## `status --json`

```json
{ "version": 1, "installationId": "…", "state": "stopped" }
```

`version` is the format of this object. `state` is `stopped`, `running` or `stale`; `pid` is present for `running` and `stale`. When there is no installation the command prints nothing on standard output and exits 1: that is the unenrolled state, and the message on standard error says to run `init`. The text form of `status` also says that the installation is not enrolled.

## Instance guard

`instance.lock` in the home names the process holding it by its process identifier and start time, so a recycled identifier is not mistaken for the holder. The start time is what `ps` prints in UTC, so changing the host's time zone does not make a running holder look stale. A release removes only the releaser's own lock. A process that is not the holder never clears a live one; only a process taking the guard of the same home removes a stale one, under a reclaim guard, and `status` never changes it. A first initialization under the default root holds `initialization.lock` there, so a second one started at the same moment exits 3.

## Adding a command

`runCommandLine` takes `extensions`, the place for login, connection setup, foreground start and diagnostics. A command marked `mutate` holds the instance guard while it runs, and each receives the installation and the injected transport. The shipped binary registers none.
