# Personal Worker

`@lostgradient/personal-worker` provides the `corvidae-worker` command. It creates an isolated installation home, reports its status, pairs the installation with one controller, and connects a model account the provider permits on a person's own machine. It does not start a Worker or install a service. `pair` and `unpair` reach the controller; `connect`, `models`, `refresh` and `disconnect` reach the provider and its sign-in issuer; nothing else uses the network. It runs on macOS and Linux.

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
| `connect`        | Connects a model account. Also reauthorizes or replaces one.  | Yes           |
| `connections`    | Reports each provider's connection from local records.        | No            |
| `models`         | Lists the models a connection offers.                         | May renew     |
| `refresh`        | Renews the ChatGPT credential now.                            | Yes           |
| `disconnect`     | Removes a connection and its credential.                      | Yes           |
| `capability`     | Prints the capability summary, once the owner has opted in.   | With a flag   |

`--home <path>` (or `--home=<path>`) chooses the installation home. `--json` applies to `status`, `pairing status`, `unpair`, `connections`, `models` and `disconnect`. Only `pair`, `unpair` and `connect` prompt or read standard input. Prompts, confirmations and error messages go to standard error. Errors may name the home path, including one given by `--home` or `CORVIDAE_WORKER_HOME`, and the paired controller's origin. An unrecognized flag is named back when it is a single letter (`-x`) or a long flag of lowercase letters and hyphens (`--like-this`). A flag's value, a positional argument, a code and a file's contents are never repeated.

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

## Model connections

Two providers can be connected, one account each. No pairing is needed.

```sh
corvidae-worker connect --provider chatgpt
corvidae-worker connect --provider openai --key-stdin < key-file
corvidae-worker models --provider chatgpt
corvidae-worker disconnect --provider chatgpt
```

`connect --provider chatgpt` signs in with ChatGPT in a browser on this machine. It writes `sign-in-redirect.html` in the home, readable only by its owner, opens that file and prints its path. The sign-in address itself can name the account, so it is never printed or passed to another process. The file is removed when the sign-in ends, or by the next command that writes. `--timeout <seconds>` bounds the wait (default 120, at most 600). Signing in again, also after `disconnect`, is for the same ChatGPT account: this installation refuses another one.

`connect --provider openai` takes an API key from a prompt without echo, from `--key-stdin` or from `--key-fd <n>`, never from an argument. It does not call the provider; `models` is what proves the key.

`connections` reports each provider on its own, from what is stored here; it does not ask the provider. `models` is the only command that calls the provider, once, on the connection named. A failure is never answered by trying the other one.

| State | Meaning | What to do |
| --- | --- | --- |
| `not_connected` | Nothing is connected. | `connect` |
| `connected` | A credential is stored, and the provider has not refused it. |  |
| `reauthorize_required` | It expired, was revoked or refused, or a command died half way. | `connect` or `disconnect`; `refresh` also renews a refused ChatGPT credential |
| `unreadable` | Its record is damaged. | `disconnect` removes it, then `connect` |
| `newer_version` | A newer version wrote it. Nothing here replaces or removes it. | Use that version |

A damaged sealing key or connection state makes both providers `unreadable`. `disconnect` then removes the whole connection home, both providers with it, and says so. It renames `model-connections/` to `model-connections.removing/` in one step, deletes what is inside, reports, and only then removes the empty directory. That directory left behind means a removal whose report has not been delivered: every connection command finishes deleting it first, holding the instance guard, and the next `disconnect` exits 4 and says so. If the files cannot be deleted, the command exits 3 and names where they are; with `--json`, `disconnect` also prints its object with `"local": "failed"`.

With `--json`, `connections`, `models` and `disconnect` print these:

```json
{ "version": 1, "connections": [{ "provider": "chatgpt", "state": "connected" }] }
{ "version": 1, "provider": "openai", "billing": "api-key", "models": ["…"] }
{ "version": 1, "provider": "chatgpt", "local": "removed", "remoteRevocation": "confirmed", "requestSent": true, "removedEveryConnection": false, "earlier": false, "unfinished": false }
```

In the `disconnect` object, `earlier` and `unfinished` are always present. `earlier` is about the provider named: it says the home held a note of a sign-in it can no longer revoke, which may still be active whatever happened to the current one, so end every session in the account's settings. A damaged credential record counts as such a sign-in. `false` does not clear a removal the home could not read: when `removedEveryConnection` or `unfinished` is true, end the sessions and revoke the keys in each account's settings whatever `earlier` says. `unfinished` says the object also reports an earlier removal of the stored connections that nothing had yet been told of. For an API key, `remoteRevocation` speaks for every key the home held, including one that a later `connect` replaced.

`billing` is `plan` or `api-key`. `remoteRevocation` is `confirmed`, `unconfirmed`, or `not_applicable` for an API key, which only its provider can revoke. `requestSent` says whether a revocation request was sent at all. A failure prints no JSON, apart from a removal that could not be done: its exit code and `(reason: …)` say what happened.

### What a sign-out can and cannot claim

The home keeps one durable answer to "may a token issued to this home still be live and named by no record?". `remoteRevocation` is `confirmed` only when that answer is no, a revocation request was sent and none went unconfirmed. So `confirmed` always comes with `requestSent: true`; after a refused renewal, which leaves nothing to revoke, `disconnect` reports `unconfirmed` with `requestSent: false`.

The answer is noted before a token request leaves, and before a stored token leaves the records without a confirmed revocation. An operation removes its own note when the issuer refuses its request, when it finishes with the answer saved, or when the issuer confirms the revocation of every token the note stood for: a saved renewal never removes a sign-in's note, or an earlier renewal's.

`connect --provider chatgpt` asks the issuer to revoke the sign-in it replaces, and one it was issued and did not keep (another account, a sign-in without plan use, one that `--timeout` or a failed write ended). It waits for those answers before it exits, inside the ten seconds it allows for taking a sign-in back. So `connect` twice and then `disconnect` can report `confirmed`. Each of these still makes a later `disconnect` report `unconfirmed`:

- a renewal or sign-in with no answer, with an answer that could not be saved (`refresh` and `models` then exit 6), or with its process killed part way
- a replaced or refused sign-in whose revocation the issuer did not confirm
- a registration record that could not be read

Only a command that has seen that confirmation, or a `disconnect` that has reported it, after printing, removes such a note. An interrupted `disconnect` can be run again: it finishes the removal. If the provider had already confirmed the revocation and nothing else is noted, it exits 5 with nothing connected; if it had not, it reports `unconfirmed`. An interrupted `disconnect --provider openai` reports the removal again, because the connection stays recorded until a report is delivered.

`disconnect` removes nothing, of either provider, while a record belongs to a newer version. Once the sealing key or the connection state is unreadable, only a record whose sealed envelope is newer can be recognized: a newer record inside a current envelope is removed with the rest.

A report counts as delivered when writing it completes, so a closed pipe does not count: `disconnect` then exits 3 and prints the text report on standard error. It says the next `disconnect` reports something again only when something is kept: a ChatGPT note, an API key's connection, or the directory of an unreported removal. An API key still works until it is revoked at the provider. A closed standard error never changes the exit code. If the empty directory cannot be removed after the report, `disconnect` exits 3, names it, and reports the removal again until it is gone. A standard output that was closed outright, not piped, is replaced by the runtime with one that accepts everything, and counts as delivered.

A sign-in whose last check finds `--timeout` passed does not succeed; one that passes that check has won, and the deadline no longer applies to it. What a timed-out sign-in was issued is revoked and cleared, and the message says what is left. Because one installation keeps one registration, a reauthorization that times out after the issuer answered also removes the earlier connection. Revoking what a `connect` replaced or did not keep has its requests cut off after ten seconds (the retries' waits can add about a second and a half), after which it is reported as unconfirmed.

A provider answer of 403 refuses that request, not necessarily the credential (a region block answers a good key that way). `models` then exits 8, says so and marks nothing.

### Where a model account is permitted

Only on one person's own macOS or Linux machine. A machine with `/.dockerenv`, `/run/.containerenv`, a `container` variable or `KUBERNETES_SERVICE_HOST`, or where one of those files cannot be checked, is refused with exit 9 by everything but `disconnect`, which removes the credential and, since it sends nothing, reports revocation as unconfirmed. No flag overrides this. The limit: a remote virtual machine with none of these signs reads as a local machine, the same limit Interborough records for its own home.

The ChatGPT plan follows the declaration Interborough uses (`@lostgradient/host-eligibility`): a user's own installation, for interactive and unattended work. An OpenAI API key is allowed the same way, which is narrower than the provider requires and can be widened later.

### Capability summary

Off until `capability --share`. `capability` then prints one JSON object with the providers, billing modes and workloads, and nothing that names an account. Nothing sends it anywhere.

```json
{
  "version": 1,
  "generation": "…",
  "providers": [
    {
      "provider": "chatgpt",
      "mode": "plan",
      "billing": "plan",
      "workloads": ["interactive", "unattended"]
    }
  ]
}
```

A credential the provider refused is left out until it is renewed or replaced. `generation` names the credentials and policy the summary describes. After a renewal an earlier summary is stale and has to be produced again, while the opt-in stands. Connecting, disconnecting, a change of policy and `capability --withdraw` end the opt-in.

### Connection files

They are in `model-connections/` in the home, a Bungalow home of its own. The records are sealed with a key kept beside them in its `secrets/`, both readable only by the owner, and bound to this installation, so a copy of the directory gives another installation nothing. Sealing protects a record copied without the key, not against someone who can read the whole home.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. For `status`, installed with the Worker stopped or running. |
| 1 | No installation: any command that needs one. |
| 2 | `status` found a stale instance guard: the process it names is gone. |
| 3 | Refused or failed: an unsafe or unreadable home, malformed or newer data, a guard another process holds, a pairing or sign-in that did not complete, or a `disconnect` whose report could not be written or whose emptied directory could not be removed. |
| 4 | Removed here, but revocation was not confirmed: `unpair`, `pairing status` after it, or `disconnect`. |
| 5 | `not_connected`: the provider has no connection here. |
| 6 | `reauthorize_required`: the credential expired, was rejected or was half saved. |
| 7 | `quota_exhausted`: the account used up its limit. |
| 8 | `provider_unavailable`: the provider or issuer gave no usable answer, or answered 403. |
| 9 | `ineligible`: this machine, account or plan is not permitted. |
| 64 | Usage error: an unknown command or flag, a missing value, or several default installations to choose from. |

Codes 5 to 9 print their reason as `(reason: …)` on standard error.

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

`runCommandLine` takes `extensions`, the place for foreground start and diagnostics. A command marked `mutate` holds the instance guard while it runs, and each receives the installation and the injected transport. The shipped binary registers none.
