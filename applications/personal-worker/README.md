# Personal Worker

`@lostgradient/personal-worker` provides the `corvidae-worker` command. It creates an isolated installation home, reports its status, pairs the installation with one controller, connects a model account the provider permits on a person's own machine, and runs the paired Worker in the foreground for one approved model, or on macOS has launchd [keep it running](#running-as-a-service). `pair`, `unpair` and `doctor --check-controller` reach the controller; `connect`, `models`, `refresh` and `disconnect` reach the provider and its sign-in issuer; `run` reaches the controller, the engine `--engine` names if there is one, the provider and the issuer; nothing else uses the network. It runs on macOS and Linux.

From the corvidae root, after `bun install --frozen-lockfile`:

```sh
./applications/personal-worker/src/main.ts init
./applications/personal-worker/src/main.ts status --json
```

Run the file itself, as above, rather than through `bun <path>`: its first line stops Bun caching the sources under `HOME`, which `bun <path>` would otherwise do, even for `help`. That line also stops Bun reading `.env` and `bunfig.toml` from the directory the command is run in, and `tsconfig.json` and `jsconfig.json` from it and the directories above it; `bun <path>` reads them, so a directory you did not write could redirect the command or run other code in its place. An installed candidate's command does the same. Connections to an HTTPS controller and a `wss` engine verify the certificate even when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set.

## Installing a candidate

A candidate is an installable npm package of this Worker, built from a checkout into one file and not published anywhere. From `applications/personal-worker`:

```sh
bun run package:candidate --version 0.1.0-candidate.1 --out <empty-folder>
```

The folder then holds the package and `candidate.json`, which records the source commit, whether the checkout was clean, each packed file's SHA-256 and the packages bundled into it. Install the file on the machine that will run it:

```sh
npm install --global --offline --ignore-scripts ./lostgradient-personal-worker-0.1.0-candidate.1.tgz
corvidae-worker version
```

It needs [Bun](https://bun.sh) on `PATH`, at least the version its `engines.bun` names, and macOS or Linux. Without that Bun the command exits 3, says which version it needs and creates nothing. Nothing else from this repository is needed. A model account is not permitted in a container, so `connect` and `run` are refused there. Windows is not supported.

## Commands

| Command          | What it does                                                  | Changes files |
| ---------------- | ------------------------------------------------------------- | ------------- |
| `help`           | Shows the commands and flags. Also `--help` and `-h`.         | No            |
| `version`        | Shows the version. Also `--version`.                          | No            |
| `init`           | Creates the installation, or reports the one already there.   | First time    |
| `status`         | Reports the installation and whether its Worker is running.   | No            |
| `doctor`         | Diagnoses the installation and says how to repair it.         | No record     |
| `pair`           | Pairs with a controller, using a one-use code.                | Yes           |
| `pairing status` | Reports the stored pairing without contacting the controller. | No record     |
| `unpair`         | Removes the pairing and its local credentials.                | Yes           |
| `connect`        | Connects a model account. Also reauthorizes or replaces one.  | Yes           |
| `connections`    | Reports each provider's connection from local records.        | No            |
| `models`         | Lists the models a connection offers.                         | May renew     |
| `refresh`        | Renews the ChatGPT credential now.                            | Yes           |
| `disconnect`     | Removes a connection and its credential.                      | Yes           |
| `capability`     | Prints the capability summary, once the owner has opted in.   | With a flag   |
| `run`            | Starts the paired Worker here and serves one approved model.  | Yes           |
| `service`        | [Installs, inspects and removes](#running-as-a-service) it.   | Except status |

`--home <path>` (or `--home=<path>`) chooses the installation home. `--json` applies to `status`, `doctor`, `pairing status`, `unpair`, `connections`, `models` and `disconnect`. Only `pair`, `unpair`, `connect`, `run` and `service install` prompt or read standard input. Prompts, confirmations and error messages go to standard error. Errors may name the home path, including one given by `--home` or `CORVIDAE_WORKER_HOME`, and the paired controller's origin. An unrecognized flag is named back when it is a single letter (`-x`) or a long flag of lowercase letters and hyphens (`--like-this`). A flag's value, a positional argument, a code and a file's contents are never repeated.

## Diagnosing

`doctor [--json] [--check-controller] [--home <path>]` reports what is known about this installation from this computer, and one repair sentence for each problem found. `doctor --json` is the redacted report to share: every value in it is a fixed word, a version, an installation identifier, `true`, `false` or a registration time, so it carries no path, origin, scope, owner, account, key or token. The text form is built from the same report.

`doctor` takes no guard and changes no record. Reading the pairing database marks its `-shm` file and can create an empty `-wal`; after a `pair` that was killed, the read also moves the `-wal` into the database, which changes the files and not the record. SQLite also gives an empty `-wal` the database's mode and deletes a stray `-journal` file. It opens no credential: a machine secret and a saved connection are judged by whether their files exist, so `present` can still be refused, expired or signed out (`connections` judges a connection). To list saved connections it unseals the connection state, and to recognize a newer version it unseals the eligibility record and the connection list. The first two hold account identifiers, which are never printed, and none of the three holds a token or a key. A newer API key or ChatGPT record inside a current envelope is therefore not reported here; `connections` reports it.

It contacts nobody unless `--check-controller` is given. Then, for a paired installation whose secret can be read, it asks the recorded controller once, read-only, whether the pairing still stands, authenticating with the machine key. If it does and this home has recorded its position, `doctor` also asks whether the home is an [older copy](#restoring-an-old-copy-of-a-home): once, and again if a running Worker has moved the position meanwhile, three times at most. In any other case `controller` is `not_checked` and a finding says why. `revoked` comes only from the controller's own answer about this generation; a controller that cannot be reached or gives no usable answer says nothing about revocation.

`unknown` means a value applies and cannot be learned from here; `not_applicable` means it does not apply. `live` comes from the record a serving `run` keeps in [`live.json`](#livejson):

| `live` value | When it is known |
| --- | --- |
| `state`, `healthy`, `ready`, `capabilities` | While a process holds the instance guard: it is alive, the record names it, and the record was written between 0 and 30 seconds ago. With the guard free: only when the record's `state` is `stopped`, and then `healthy` and `ready` are `false`, however old it is. |
| `lastRegistration` | Whenever the record can be read and holds one, however old it is and whoever wrote it. It is when `run` last saw the engine accept a registration. |
| `providerSession`, `quota` | Never. |

Otherwise each is `unknown`. So a Worker that was killed, or whose record is missing, damaged or newer, is never reported healthy. The record adds no finding and changes no exit code. `ready` is what the Worker knew at its last look, not an answer from the controller or the engine.

`pairing.installationId` is the identifier the controller knows, and the one to revoke there. `installation.installationId` is local to this computer.

| `doctor` exit code | Meaning                                                       |
| ------------------ | ------------------------------------------------------------- |
| 0                  | No finding.                                                   |
| 1                  | No installation, whatever else was found.                     |
| 3                  | At least one finding, or an unexpected failure.               |
| 64                 | Usage error, or several default installations to choose from. |

| Finding | Repair |
| --- | --- |
| `not_installed` | Run `init`; with `--home`, name a new or empty directory. |
| `several_installations` | Name one with `--home <path>`. |
| `installation_unreadable` | No command repairs this: if the home is a link or a file, point `--home` at the real directory; otherwise run `init --home <new directory>`, connect and pair there, and revoke the old pairing on the controller. |
| `installation_newer` | Use the newer corvidae-worker that wrote it. |
| `stale_lock` | Nothing to do: the next `pair`, `unpair`, `connect`, `refresh` or `disconnect` clears it. |
| `lock_unreadable` | No command clears it: once no corvidae-worker process is running, delete `instance.lock`. |
| `lock_unverified` | Run `status` to see the process number; when that process has ended, run `doctor` again. |
| `host_ineligible` | Model accounts work only on your own macOS or Linux machine, outside a container; `disconnect` still works here. |
| `not_paired` | Run `pair --origin <origin> --scope <scope-id>` with a new code. |
| `revocation_unconfirmed` | Revoke the installation shown under pairing on the last controller, which `pairing status` names. |
| `pairing_unfinished` | Run `pair` again with the same origin and scope; if it reports the attempt expired or refused, run it once more with a new code. If it still can’t finish, run `unpair`, revoke on the controller if it cannot confirm, then `pair` with a new code. |
| `pairing_revoked` | Run `unpair`, then `pair` with a new code. |
| `unpair_unfinished` | Run `unpair` again. |
| `pairing_unreadable` | `pair` and `unpair` refuse this record: revoke this Worker on the controller, move `enrollment.sqlite` and its `-wal` and `-shm` files out of the home, then run `pair`. |
| `pairing_newer` | Use the newer corvidae-worker that wrote it. |
| `position_unreadable` | This home's record of its position is damaged. In Interborough, remove this Worker's access. Then run `unpair`, and `pair` with a new code. |
| `pairing_credential_missing` | If `secrets` in the home is a folder you cannot open, give yourself access to it (`chmod 700`) and run `doctor` again; if it is a link or a file, move it out of the home. If this finding stays, run `unpair`; if it cannot confirm revocation, revoke the installation on the controller; then run `pair`. |
| `rotation_unfinished` | No command finishes a key change: run `unpair`, revoke on the controller if it cannot confirm, then `pair`. |
| `no_connection` | Run `connect --provider chatgpt` or `connect --provider openai`. |
| `connection_credential_missing` | Run `connect` again for that provider. |
| `connections_unreadable` | Check the files can be read; if they can, `disconnect --provider openai` removes both connections, then `connect` again and end the old sessions and keys at each account. If `disconnect` refuses, move `model-connections/` out of the home, then connect again. |
| `connections_newer` | Use the newer corvidae-worker that wrote them; this one will not remove them. |
| `removal_unfinished` | Run `disconnect --provider <name>` to finish and report it; it also removes that provider’s current connection, so connect it again if you need it. |
| `controller_revoked` | Run `unpair`, then `pair` with a new code. |
| `controller_replaced` | The controller holds a newer pairing: run `unpair`, revoke on the controller if it cannot confirm, then `pair`. |
| `controller_owner_changed` | Run `unpair`, move `enrollment.sqlite` and its `-wal` and `-shm` files out of the home, then `pair` with a new code: the controller keeps this installation for another owner. |
| `controller_old_copy` | This home is an older copy: the same Worker has run since it was made, and starting it could pay for a call twice. In Interborough, remove this Worker's access. Then run `unpair`, and `pair` with a new code. |
| `controller_not_recognized` | Check `pairing status` names the controller you expect, on the right port; if that controller no longer lists this installation, run `unpair`, move `enrollment.sqlite` and its `-wal` and `-shm` files out of the home, then `pair` with a new code. |
| `controller_unreachable` | Start the controller at the recorded origin and run `doctor --check-controller` again; it may also be unable to confirm the administrator who paired this Worker. |
| `controller_grant_expired` | The controller’s grant has already passed: check both computers’ clocks, then check again. |
| `controller_inconclusive` | Check again; if it repeats, compare the Worker’s and controller’s versions. |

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

At a terminal, echo stays off from the first prompt until the command ends, and anything typed while no prompt is shown is discarded. A code or key typed at a prompt is never shown, also when the command is stopped, and what the command had not read yet is discarded rather than left for the shell. Only what is typed or pasted after the command has given the terminal back goes to the shell.

## Unpairing

`unpair` stops admission, asks the controller to revoke, and deletes the local credentials whether or not the controller answers. Only the owner may revoke, so when it is about to ask the controller it asks you for an owner revocation code (press Enter if you have none, or supply it with `--code-stdin` or `--code-fd`). By then admission has stopped and `unpair` finishes: a prompt that times out, or Ctrl-C there, removes the pairing without the code. It also confirms a revocation the owner already made on the controller. When neither applies, it says that revocation is not confirmed and exits 4. Revoke the installation on the controller before pairing with that controller again, which refuses while it holds the old pairing. `pairing status` keeps reporting the unconfirmed revocation until the installation pairs again.

`pair` and `unpair` hold the instance guard, so they are refused while a Worker runs, and `status` reports them as running. That means `unpair` cannot stop the admissions of a running Worker: stop it first.

## Running the Worker

`run` keeps the paired installation online as a Weft Worker until it is stopped. It hosts one Activity, `model.generate`, which sends the text messages of one model step to one model over this machine's own connection, and returns the text and the token counts the provider stated. The installation has to be paired, and the provider connected, first.

```sh
corvidae-worker run --provider openai --model <model-id>
```

It connects to the Interborough it is paired with, on a queue that belongs to this installation alone, and proves who it is with its pairing key, so it asks for nothing. Interborough's Workers page then shows it as connected, with the model and who pays for it. The Worker tells Interborough the scope, the connection's name and revision, the provider, how it is billed and the model; no key, account or email address is sent. It gets work only from an agent that is set up to use it.

`--provider` and `--model` are your approval, for this run only: a task that names another connection, payer, model or any tool makes no provider request.

To serve a Weft server that isn't Interborough, name its worker stream with `--engine`:

```sh
corvidae-worker run --engine wss://<engine-host>/v1/tasks/<queue>/stream --provider chatgpt --model <model-id>
corvidae-worker run --engine wss://<engine-host>/v1/tasks/<queue>/stream --provider openai --model <model-id> --key-stdin < engine-key-file
```

It then asks for the engine key without echoing it, or reads it from `--key-stdin` or `--key-fd <n>`; `--timeout <seconds>` bounds that wait (default 120, at most 600). The key is held in memory for this run only. Those three flags need `--engine`, which takes `wss:`, or `ws:` for `localhost`, `127.0.0.1` and `[::1]`, with a `/v1/tasks/<queue>/stream` path and no credentials, query or fragment. Below, "the engine" is whichever of the two servers the Worker connects to.

Standard output first names what a controller has to claim for a task, then says when the Worker starts and stops taking work, then has one line for each call:

```text
Installation: <pairing-installation-id>
Owner: <principal-id>
Scope: <scope-id>
Generation: 1
Connection: <scope-id>/openai
Revision: 1
Billing: api-key
Model: <model-id>
Not ready.
Ready.
Receipt <operation-id>: succeeded, openai, <model-id>, billed to api-key
```

A task's input is `{ "model": "<model-id>", "tools": [], "input": { "messages": [{ "role": "user", "content": "…" }] } }`, where a role is `system`, `user` or `assistant` and content is text. Any other input is denied without a provider request. Its result has a `status`, says whether the call was `dispatched`, and once completed carries the `output` `{ "text": "…", "usage": { "inputTokens": 11, "outputTokens": 7, "cachedInputTokens": 4 } }`, without any count the provider did not state. Weft names an Activity on the wire after its workflow, so `model.generate` is the Activity `generate` of a workflow of type `model`.

Each call also appends one event to `receipts.jsonl` in the home (mode `0600`): the outcome, the token counts the provider reported and who was billed. It holds no prompt, answer, key or charge.

### Stopping and restarting

Ctrl-C or `SIGTERM` stops the Worker with exit 0. The first one takes no more work and gives a running call 30 seconds to finish and the engine to take its result; the second ends both waits. From the second stop, or the end of the 30 seconds, `run` waits for no other computer: not the engine, the provider, the controller or the sign-in service. When a call was ended, or the process was killed, nobody can say whether the provider completed it: its task ends `ambiguous`, its receipt says `started`, and no later start sends it again. The same holds for a workflow's retry of that step. A result the engine did not take before the stop is lost too, so its task also ends `ambiguous` once it is delivered again, though its receipt says `succeeded`. If the controller revokes the pairing, `run` stops by itself with exit 3.

A stop can also cut off a ChatGPT renewal. The task then fails as `unknown_outcome`, with no request to the provider. The stored sign-in stays as it was, with a note that a token may still be live, so a later `disconnect` reports `unconfirmed`. If the sign-in service had not renewed it, the next `run` does. If it had, the stored token is spent: the next task ends `reauthentication`, and `run` asks for `connect`.

### Messages while it runs

`Not ready.` on standard output, with nothing on standard error, means the Worker can't reach the controller or the controller can't confirm the pairing now, for example while Interborough restarts. The Worker keeps trying. If it lasts, `doctor --check-controller` in another terminal says why.

| Message on standard error | Meaning |
| --- | --- |
| `Cannot register with the engine; retrying.` | The engine is unreachable or refused the key. Tasks stay queued. Check the address and the key; a new key needs a new start. |
| `Cannot register with Interborough; retrying.` | Interborough confirms the pairing but the connection failed. The Worker keeps trying. If it lasts, run `doctor --check-controller`. |
| `Interborough is too old to check this Worker. Update Interborough; this Worker will keep trying.` | This Interborough can't check whether the home is an [older copy](#restoring-an-old-copy-of-a-home), so no model call is sent. Tasks that arrive while the Worker is connected end `disconnected`. Said once for each `run`. |
| `Connection blocked. Stop, run connect, then run again.` | The provider rejected the sign-in or the key. Later tasks are refused until you do as it says. |
| `Cannot write receipts.jsonl; the next run writes the missing receipts.` | The file cannot be written, for example because the disk is full. Calls go on. Said once until a receipt is written again. |
| `Cannot write live.json; doctor cannot report this Worker.` | The record cannot be written. The Worker goes on. Said once until the record is written again. |
| A line that starts with `[weft]` | A warning from the engine's client. Characters a terminal would act on are written as `\u{…}`. |

Used-up quota, a model refusal, a filter, an output limit or a provider error ends that task only, and the next one is sent. A failed call is never repeated.

### Limits

- After a 401 or 403, `run` keeps taking tasks and refusing them, which uses up the queue, and both providers are blocked: run `connect` for each one you use.
- A 403 counts as a rejected sign-in or key here, though it can have another cause, such as a region block.
- The run identity in a receipt is the operation's own identifier: a task names no agent run.
- A revoked engine key and an unreachable engine look alike, so `run` keeps retrying both.
- A workflow identifier used again reads as a retry of the earlier workflow, so its call is never sent.
- Nothing reads `receipts.jsonl` yet. It grows without bound, and can hold the same `eventId` twice.
- After a restart, the engine hands over the old session's task at once, even if its lease has not ended. If the old connection went silent, the engine refuses the new one until it gives the old one up.
- A power cut can lose the newest record of a call, though the call was sent, so a retry could call the provider again. A process that dies loses none.
- The connection revision in a task's claim is not compared with the one `run` prints, so a task queued before a new `connect` runs over the new connection.

### Trying it on this machine

This runs the real command as its own process against a loopback engine, a throwaway controller and a fake provider. It needs no account and no network:

```sh
cd applications/personal-worker
bun ../../scripts/bun-test.ts ./src/worker-start.integration.test.ts
```

## Moving between versions

A home belongs to no one version, so a newer or an older `corvidae-worker` can take it over where it is:

- **To upgrade:** stop the Worker, then start the new version on the same home.
- **To go back:** stop the Worker, then start the old version on the same home.

Neither needs a new pairing or a new `connect`, and queued tasks wait for whichever version starts next. A call that was cut off ends `ambiguous` and is never sent again, by either version, as after any other restart. While one version runs, the other exits 3 and names the process that holds the home.

An older version refuses a record it is too old to read: the command exits 3, says that a newer version wrote it and leaves it as it is, so use the newer version again. A newer API key or ChatGPT record stops its own provider and every `disconnect`. A newer sealing key, connection state, eligibility record or connection list stops both providers, and `run` with them. A newer [`live.json`](#livejson) stops nothing: it describes a process that has ended, so `run` replaces it.

### Restoring an old copy of a home

A restored copy has forgotten every call made since it was taken, so a task that is delivered again could be paid for twice. Interborough remembers how far the home had come. It refuses a copy that is behind, and `run` then exits 3 before it calls a provider.

1. Stop the Worker, then put the copy where the home was.
2. In Interborough, remove this Worker's access.
3. Run `unpair`.
4. Run `pair` with a new code.
5. Run `connections`, and `connect` for a provider that asks for it.
6. Run `run`.

Tasks queued for the old pairing are not sent. If the home you replaced still exists somewhere, its key is no longer known, so it can't serve again.

When a home and its copy both run, whichever makes a call first goes on. The other one says `Ready.` until its own next call or start, and is refused then, even if it is the original.

The check doesn't catch everything. A call can still be paid for twice:

- when Interborough and the home are both restored from one backup, such as a backup of the whole computer: they agree with each other, and nothing is refused;
- when an old copy starts before the healthy home does, for a pairing from before this check existed or after Interborough alone was restored;
- when either home is run by a version of `corvidae-worker` from before this check;
- when, after pairing again, an engine gives out old work again as a new task;
- when a home was copied while its Worker ran. Stop the Worker before you copy.

A power cut can also set a home back, though not a process that dies. A healthy home may then be refused and need pairing again. If Interborough lost its last writes too, nothing is refused and the last call may be paid for twice.

This program never makes a copy. One you make yourself holds the pairing secret and the provider keys in readable form: the pairing secret is plain text, and the key that opens the sealed records lies beside them.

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

`connections` reports each provider on its own, from what is stored here; it does not ask the provider. `models` calls the provider once, on the connection named; the only other command that calls a model provider is `run`. A failure is never answered by trying the other one.

| State | Meaning | What to do |
| --- | --- | --- |
| `not_connected` | Nothing is connected. | `connect` |
| `connected` | A credential is stored, and the provider has not refused it. |  |
| `reauthorize_required` | It expired, was revoked or refused, or a command died half way. | `connect` or `disconnect`; `refresh` also renews a refused ChatGPT credential |
| `unreadable` | Its record is damaged. | `disconnect` removes it, then `connect` |
| `newer_version` | A newer version wrote it, or a record both providers use. Nothing here replaces or removes it. | Use that version |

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

## Running as a service

On macOS, `service` has launchd keep the Worker running for one home: it starts when you sign in and comes back after a crash. It runs `run` as it is, so everything under [Running the Worker](#running-the-worker) holds. It needs an installed candidate, a paired installation and a connected provider, and no elevation.

```sh
corvidae-worker service install --provider openai --model <model-id>
corvidae-worker service status
corvidae-worker service stop
corvidae-worker service restart
corvidae-worker service remove
```

| Command | What it does |
| --- | --- |
| `service install` | Writes the launch agent and loads it. With the same values it changes nothing; with new ones it stops the old Worker, then writes and loads. |
| `service status` | Says whether the agent is absent, installed, loaded or changed by someone else, whether the home is held, and where the error log is. |
| `service stop` | Unloads the agent until your next sign-in. |
| `service restart` | Unloads it if it is loaded, and loads it again. |
| `service remove` | Unloads it and deletes what `install` wrote. The pairing, the connections and the receipts stay. |

`--dry-run` on `install`, `stop`, `restart` and `remove` prints the file and the `launchctl` calls and does neither. Each command is safe to repeat, and finishes what an interrupted one left. Run `service remove` before `unpair` or before deleting the home. A home deleted first leaves an agent that fails once at each sign-in.

Installing is an approval that lasts: the one provider and model you name may be used whenever you are signed in, until `service remove`. With `--engine <address>`, `install` also asks for the engine key at the terminal, or reads it from `--key-stdin` or `--key-fd <n>`, and keeps it in a file. Anything running as you, and any backup or copy of the home, can read that file, as with the pairing secret already there. Without `--engine` no key is asked for or stored.

A crash is restarted and a refusal is not. When the Worker exits, for example because its pairing was revoked or its connection needs `connect`, it stays off until you fix the cause and run `service restart`, or sign in again. While a foreground `run` holds the home the agent exits 3, and while the agent holds it `run` exits 3.

The agent gets one environment variable, a `PATH` of Bun's folder, `/usr/bin` and `/bin`. Nothing else from your shell reaches it, so a proxy or certificate setting in a shell profile does not apply. Off macOS every `service` command exits 9 (`service_manager_unsupported`).

### What is stored where

| Path | What it is |
| --- | --- |
| `~/Library/LaunchAgents/com.lostgradient.corvidae-worker.<installation-id>.plist` | The launch agent. The identifier is the one in [`installation.json`](#installationjson). |
| `<home>/service/agent.plist` | A copy of it. A file under `LaunchAgents` that differs from the copy is someone else's: `install`, `stop`, `restart` and `remove` name it and touch nothing. |
| `<home>/service/engine-key` | The engine key, mode `0600`, with `--engine` only. The agent reads it as standard input. |
| `<home>/service/error.log` | The Worker's standard error. Its standard output is discarded: see `status` and `receipts.jsonl`. It grows without bound. |
| `<home>/service.lock` | Held while a `service` command changes something. |

To stay in the foreground instead, run `service remove` and then [`run`](#running-the-worker) with the same `--provider`, `--model` and `--engine`.

### Removing it by hand

If the command cannot run, unload the agent, delete its file, then delete what the home keeps for it:

```sh
launchctl bootout gui/$(id -u)/com.lostgradient.corvidae-worker.<installation-id>
rm ~/Library/LaunchAgents/com.lostgradient.corvidae-worker.<installation-id>.plist
rm -rf <home>/service <home>/service.lock
```

A `service install` that was killed can also leave `~/Library/com.lostgradient.corvidae-worker.<installation-id>.plist.staged`, which is safe to delete.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. For `status`, installed with the Worker stopped or running. |
| 1 | No installation: any command that needs one. |
| 2 | `status` found a stale instance guard: the process it names is gone. |
| 3 | Refused or failed: an unsafe or unreadable home, malformed or newer data, a guard another process holds, a pairing or sign-in that did not complete, a `run` that is not paired, was interrupted at its key prompt or was stopped by a revocation or because its home is an older copy, or a `disconnect` whose report could not be written or whose emptied directory could not be removed. |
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

## `live.json`

`run` writes what it knows of itself, with mode `0600`, while it serves:

```json
{
  "version": 1,
  "holder": "9c1e4f7a-2b63-4d18-a5c0-8e7f31d9b246",
  "state": "admitting",
  "healthy": true,
  "ready": true,
  "capabilities": [],
  "lastRegistration": "2026-12-27T18:30:00.000Z",
  "writtenAt": "2026-12-27T18:45:10.000Z"
}
```

`holder` is the token of the instance guard that `run` holds. The file is replaced whole when `state`, `healthy`, `ready` or `capabilities` changes, and otherwise every ten seconds; a last one says `stopped`. It holds no secret, prompt or answer. It describes one process, so `run` replaces whatever is there, a newer version's record included, while `doctor` reads nothing from a record with unknown fields, malformed values or a newer version. A process killed while writing can leave `live.json.tmp`, which the next write reuses.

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

The command calls four `POST` paths under the origin, `/worker-pairing/v1/generation`, `observe`, `command` and `position`, carrying the [version 1 pairing contract](../../packages/backchannel/documentation/worker-contracts.md). The machine credential travels as a bearer token with `x-corvidae-key-id`, and the owner's one-use code as `x-corvidae-owner-code` on `start` and `revoke`. Interborough serves these paths; the tests use a throwaway controller.

## Instance guard

`instance.lock` in the home names the process holding it by its process identifier and start time, so a recycled identifier is not mistaken for the holder. The start time is what `ps` prints in UTC, so changing the host's time zone does not make a running holder look stale. A release removes only the releaser's own lock. A process that is not the holder never clears a live one; only a process taking the guard of the same home removes a stale one, under a reclaim guard, and `status` never changes it. A first initialization under the default root holds `initialization.lock` there, so a second one started at the same moment exits 3.

## Adding a command

`runCommandLine` takes `extensions`. An extension runs only where there is an installation and takes no flags, so `doctor` and `run` are built in. A command marked `mutate` holds the instance guard while it runs, and each receives the installation and the injected transport. The shipped binary registers none.
