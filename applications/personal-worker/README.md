# Personal Worker

`@lostgradient/personal-worker` provides the `corvidae-worker` command. It creates an isolated installation home, reports its status, and pairs the installation with one controller. It does not start a Worker or install a service. Only `pair` and `unpair` use the network. It runs on macOS and Linux.

From the corvidae root, after `bun install --frozen-lockfile`:

```sh
./applications/personal-worker/src/main.ts init
./applications/personal-worker/src/main.ts status --json
```

Run the file itself, as above, rather than through `bun <path>`: its first line stops Bun caching the sources under `HOME`, which `bun <path>` would otherwise do, even for `help`. That line also stops Bun reading `.env` and `bunfig.toml` from the directory the command is run in; `bun <path>` reads both, so a directory you did not write could redirect the command or run code in it. Requests to an HTTPS controller verify its certificate even when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set.

## Commands

| Command          | What it does                                                  | Changes files |
| ---------------- | ------------------------------------------------------------- | ------------- |
| `help`           | Shows the commands and flags. Also `--help` and `-h`.         | No            |
| `version`        | Shows the version. Also `--version`.                          | No            |
| `init`           | Creates the installation, or reports the one already there.   | First time    |
| `status`         | Reports the installation and whether its Worker is running.   | No            |
| `pair`           | Pairs with a controller, using a one-use code.                | Yes           |
| `pairing status` | Reports the stored pairing without contacting the controller. | No record     |
| `unpair`         | Removes the pairing and its local credentials.                | Yes           |

`--home <path>` (or `--home=<path>`) chooses the installation home. `--json` applies to `status`, `pairing status` and `unpair`. Only `pair` and `unpair` prompt or read standard input. Prompts, confirmations and error messages go to standard error. Errors may name the home path, including one given by `--home` or `CORVIDAE_WORKER_HOME`, and the paired controller's origin. An unrecognized flag is named back when it is a single letter (`-x`) or a long flag of lowercase letters and hyphens (`--like-this`). A flag's value, a positional argument, a code and a file's contents are never repeated.

## Pairing

A controller gives the owner a pairing code that works once. Interactively:

```sh
corvidae-worker pair --origin https://control.example.com --scope <scope-id>
```

The command asks for the code without echoing it, then shows the controller origin, scope, installation and owner, and claims nothing until you type `yes`. The installation shown is the one the controller binds; the pairing has its own identifier, separate from `installation.json`.

Unattended, supply the code on standard input or an inherited descriptor and pass `--yes` to approve what is printed:

```sh
corvidae-worker pair --origin https://control.example.com --scope <scope-id> --yes --code-stdin < code-file
corvidae-worker pair --origin https://control.example.com --scope <scope-id> --yes --code-fd 3 3< code-file
```

A code is never an argument: `--code` is refused without being repeated. Without a terminal and without `--code-stdin` or `--code-fd`, `pair` refuses at once. `--timeout <seconds>` bounds the code and confirmation waits (default 120, at most 600).

The origin must be exact: HTTPS, or HTTP for `localhost`, `127.0.0.1` and `[::1]`, with no credentials, path, query or trailing slash. Redirects are refused, and a loopback controller is never reached through a proxy.

### When pairing stops short

| What happened | What is kept | What to do |
| --- | --- | --- |
| Code expired, already used or unknown | Nothing | Run `pair` with a new code. |
| You did not type `yes` | Nothing here. The controller keeps the attempt up to five minutes. | Run `pair` with a new code after the time shown. |
| The confirmation timed out or was interrupted | The attempt | Run `pair` again. It asks about the same attempt, and needs no new code. |
| The claim was sent and saving failed, or the controller no longer knows the attempt | The confirmed attempt | Run `pair` again, which needs no new code, or `unpair`. |

Pairing with a different controller or scope is refused until `unpair`. It is also refused after an `unpair` whose revocation was never confirmed, because the old controller may still accept this installation and the record is what names it. Revoke the installation there, then pass `--forget-unrevoked` to pair elsewhere; the command says which controller and installation it is forgetting. Pairing with the old controller again needs no flag.

The code is sent to the origin you typed when the attempt starts, before the summary you confirm. Check `--origin` before entering a code.

At a terminal, echo stays off from the first prompt until the command ends, and anything typed while no prompt is shown is discarded.

## Unpairing

`unpair` stops admission, asks the controller to revoke, and deletes the local credentials whether or not the controller answers. Only the owner may revoke, so when it is about to ask the controller it asks you for an owner revocation code (press Enter if you have none, or supply it with `--code-stdin` or `--code-fd`). By then admission has stopped and `unpair` finishes: a prompt that times out, or Ctrl-C there, removes the pairing without the code. It also confirms a revocation the owner already made on the controller. When neither applies, it says that revocation is not confirmed and exits 4. Revoke the installation on the controller before pairing with that controller again, which refuses while it holds the old pairing. `pairing status` keeps reporting the unconfirmed revocation until the installation pairs again.

`pair` and `unpair` hold the instance guard, so they are refused while a Worker runs, and `status` reports them as running. That means `unpair` cannot stop the admissions of a running Worker: stop it first. No shipped command starts one yet.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. For `status`, installed with the Worker stopped or running. |
| 1 | No installation: `status`, `pair`, `pairing status` and `unpair`. |
| 2 | `status` found a stale instance guard: the process it names is gone. |
| 3 | Refused or failed: an unsafe or unreadable home, malformed or newer data, a guard another process holds, or a pairing the controller or operator did not complete. |
| 4 | `unpair`, or `pairing status` after it: removed here, but the controller never confirmed revocation. |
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

`version` is the format of this object. `state` is `stopped`, `running` or `stale`; `pid` is present for `running` and `stale`. When there is no installation the command prints nothing on standard output and exits 1: that is the unenrolled state, and the message on standard error says to run `init`. The text form of `status` points to `pairing status` for the pairing.

## `pairing status --json` and `unpair --json`

```json
{ "version": 1, "state": "active", "generation": 1, "installationId": "…", "origin": "https://control.example.com", "scopeId": "…", "principalId": "…" }
{ "version": 1, "local": "removed", "remoteRevocation": "unconfirmed", "secrets": "removed" }
```

`state` is `unpaired`, `pairing`, `confirmed`, `active`, `revoked` or `unpairing`. `remoteRevocation` is absent from `pairing status` until an unpair records one, and is `not_applicable` from `unpair` when there was nothing to remove.

## Pairing files and the controller protocol

The pairing is one record in `enrollment.sqlite`, in the format `@lostgradient/worker-host` owns. It holds no secret. Each machine credential is one owner-only file in `secrets/`; `pair` and `unpair` delete the temporary file a crash can leave there.

`pairing status` writes no record, but reading the database marks its `-shm` file, a known limit. An empty `enrollment.sqlite` is reported and left as it is.

The command calls three `POST` paths under the origin, `/worker-pairing/v1/generation`, `observe` and `command`, carrying the [version 1 pairing contract](../../packages/backchannel/documentation/worker-contracts.md). The machine credential travels as a bearer token with `x-corvidae-key-id`, and the owner's one-use code as `x-corvidae-owner-code` on `start` and `revoke`. These paths and headers are provisional: no production controller implements them yet, and the tests use a throwaway one.

## Instance guard

`instance.lock` in the home names the process holding it by its process identifier and start time, so a recycled identifier is not mistaken for the holder. The start time is what `ps` prints in UTC, so changing the host's time zone does not make a running holder look stale. A release removes only the releaser's own lock. A process that is not the holder never clears a live one; only a process taking the guard of the same home removes a stale one, under a reclaim guard, and `status` never changes it. A first initialization under the default root holds `initialization.lock` there, so a second one started at the same moment exits 3.

## Adding a command

`runCommandLine` takes `extensions`, the place for connection setup, foreground start and diagnostics. A command marked `mutate` holds the instance guard while it runs, and each receives the installation and the injected transport. The shipped binary registers none.
