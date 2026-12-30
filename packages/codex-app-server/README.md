# Codex App Server

`@lostgradient/codex-app-server` is a standalone client for OpenAI's Codex App Server. It gives callers typed threads and turns on Node 22 and Bun without other Corvidae packages. `CodexAppServerClient.start` runs a child process over stdio. `connectManagedCodex` uses the pinned Codex daemon over a local Unix socket so active turns can survive a host restart.

It pins Codex 0.174.0 (`PINNED_CODEX_VERSION`). A missing binary raises `CodexBinaryNotFoundError`, a binary older than the pin raises `CodexVersionError`, and a newer binary starts and reports `newer-server` through the diagnostics hook. No experimental capability is requested.

```ts
import { CodexAppServerClient } from '@lostgradient/codex-app-server';

const client = await CodexAppServerClient.start({
  approvals: {
    // Without a handler, an approval request is declined. Nothing is accepted by default.
    commandExecution: (params) => (params.command === 'bun test' ? 'accept' : 'decline'),
  },
  onDiagnostic: (diagnostic) => console.warn(diagnostic),
});
try {
  const thread = await client.startThread();
  const turn = await thread.startTurn('Reply with the word ready.', {
    sandboxPolicy: { type: 'readOnly', networkAccess: false },
  });
  for await (const event of turn) {
    if (event.method === 'item/completed') console.log(event.params.item.type);
  }
  console.log((await turn.result).status); // completed, interrupted or failed
} finally {
  await client.close();
}
```

- Threads. `startThread`, `resumeThread(id)` and `forkThread(id)` each return a `CodexThread`. `client.request(method, params)` sends any other request by name.
- Turns. `thread.startTurn(input)` takes text or the protocol's `UserInput` list and resolves once the server accepts the turn. Iterating the `CodexTurn` yields every notification the server scoped to it, in order, and ends with `turn/completed`; `turn.result` settles with the final `Turn` and its status. `turn.steer(input)` adds input to the running turn and `turn.interrupt()` ends it with the `interrupted` status.
- Sandbox. Set it per turn with `startTurn`'s `sandboxPolicy`; `CODEX_WORKSPACE_SANDBOX_POLICY` works in the thread's folder and blocks the network for commands inside the sandbox. Codex can run a command that a person approved outside the sandbox, where it can reach the network and write outside the folder. Thread-level sandbox settings are refused: `sandbox`, or a `config` key `sandbox_mode`, `sandbox_workspace_write`, `default_permissions`, `permissions` or `projects`, is a `TypeError` on `thread/start`, `thread/resume` and `thread/fork`, and the same keys passed with `-c` or `--config` fail `start`. Under `approvalPolicy: 'untrusted'` an accepted command or patch still writes, so a read-only caller also declines approvals.
- Folder settings. In a home Interborough manages or the client makes, a folder's `.codex` settings do not load. A home of your own that already stores trust for a folder still loads them.
- Approvals. `approvals.commandExecution` and `approvals.fileChange` receive the typed request and return one of the decisions the pinned schema allows. A missing handler, a handler that throws, or a decision the schema does not allow is answered with `decline`; the last two are also reported. A file change's handler also gets a preview in `context.fileChange`: at most 32 files, each with its path, its patch and, for a move, its target in `movePath`; `kind` marks one that is new or goes away. Its `complete` is true only when every file is there and was read. Other server requests are refused with a JSON-RPC method-not-found error and reported.
- Failure. A request or open turn ends with `CodexClientClosedError` when the caller closes the client (no interrupt is sent first), with `CodexProcessExitedError` when the child ends, and with `CodexLineLimitError` when a line passes `maxLineBytes` (8 MiB by default), which also closes the client.
- Diagnostics. A line that is not JSON, a message with neither `method` nor `id`, a response for an unknown id and a notification whose method the pinned protocol does not define (never routed, even for a live turn), a notification no thread or turn claims, and an early event no starting turn claims are skipped and reported through `onDiagnostic`, never thrown. A response to a request the caller already aborted is dropped without a report.
- Environment. The child gets exactly `environment`, or `PATH` and `HOME` only when none is passed; the host's environment is never inherited wholesale.
- Process ownership. The child leads its own process group; `close()` closes its input, sends SIGTERM to the group and sends SIGKILL after `terminationGraceMilliseconds`. The child is also ended when the parent exits or takes SIGTERM, SIGINT or SIGHUP, and when the parent is killed outright it ends because its input closes.

## Managed daemon

Pass an app-owned Codex home, the pinned executable, and a credential to `connectManagedCodex`. Serialize changes to the home and wait for its active turns before rotating the credential. Closing the returned client detaches it from the daemon. Reconnect with `reattach` to resume a waiting approval with the same credential. `stopManagedCodex` stops the daemon when the app is done with that home. A managed connection removes any stored `projects` table and restarts the daemon before it is used (`removeManagedCodexProjects` does the removal for a caller about to run its own process in that home). That restart, the one owed after stored trust is removed, waits for an unfinished turn: a `reattach` connects, and any other mode fails. Once the credential has changed, no connection can rejoin a turn that only awaits an approval, so the restart ends it. The managed client uses `smol-toml` for its configuration and `ws` for the Unix socket transport.

## Standalone host helpers

A host that is not Interborough (an installed Worker, a script) can find the executable, keep a model catalog and manage connections with helpers from the same entry point. None of them imports Interborough or Bureau, and none installs Codex: the host installs the pinned release and names the path.

```ts
const found = await locateCodexExecutable({ candidates: [installedPath, pathLookupResult] });
const { executable, version } = requirePinnedCodex(found); // throws CodexHostUnavailableError

// Asked for again on every connection and refresh: the account, billing mode and binary right now.
const identify = async () => ({
  account: accountLabel,
  revision: credentialRevision, // changes whenever the credential does; never the token
  billing: 'plan-token' as const,
  executableVersion: version,
});
const turns = createCodexActiveTurns();
const lifecycle = createCodexHostLifecycle({
  home: codexHome,
  identify,
  turns,
  connect: (mode) =>
    connectManagedCodex(
      { executable, codexHome, credential, client: { approvals: turns.approvals(handlers) } },
      mode,
    ),
});
const catalog = createCodexModelCatalog({
  file: join(codexHome, 'models.json'),
  identify,
  connect: () => lifecycle.connect(),
});
```

- Executable. `locateCodexExecutable` takes absolute candidate paths (a relative one is a `TypeError`) and returns a `CodexExecutableResolution`: `ready`, `incompatible` or `missing` (`LocateCodexExecutableOptions` names its options). A path that is not an executable file runs nothing; one that is runs only `--version`, with no credential in its environment, for `probeTimeoutMilliseconds` (3000 by default) on the `timers` clock (a `CodexTimers`). `requirePinnedCodex` turns anything but `ready` into `CodexHostUnavailableError` before an App Server or daemon starts.
- Identity. `CodexCatalogIdentity` is the account (an opaque, non-secret label such as an email address; never a token), the credential `revision` (an opaque label that changes when the credential does), the billing mode (`CodexBilling`) and the executable version. An absent part makes the identity unknown, and an unknown identity reads, selects and saves nothing.
- Catalog. `createCodexModelCatalog` takes a `CodexModelCatalogOptions` (the file, `identify`, and a `connect` that returns a `CodexModelSource`) and returns a `CodexModelCatalog` with `restore`, `select` and `refresh`; models are `CodexModelChoice` and results are a `CodexCatalogResult`. The file is the only owner of the cache, and its layout is not a published contract. It holds the release, the billing mode and digests of the account and the revision, and every `restore`, `select` and `refresh` compares the file with the identity at that moment, so another object, account, revision, release or billing mode never selects a saved model. Identity and models are copied before the first await of a save. `refresh` shares one client among callers with the same identity; aborting a caller rejects that caller, and the client is closed once none is left. If the identity changed while it listed, the result is `stale` and nothing is saved. A file that is malformed, truncated, has extra keys or lists a model twice is ignored.
- Connections. `createCodexHostLifecycle` takes the Codex `home` it owns (resolved to a real path, and passed to `connect`) and a `CodexHostLifecycleOptions`; it returns a `CodexHostLifecycle`. A second live lifecycle on the same home in one process throws `CodexHostUnavailableError` (`home-in-use`) until `dispose()` frees it. `connect(request)` takes a `CodexConnectRequest` and runs one connection at a time: the first starts the daemon (a `CodexConnectMode` of `start`), later ones overlapping it `reuse` it, and `reattach` rejoins. A missing or wrong executable, no credential, or an account or billing mode that differs from the caller's `billedTo` and `account` is refused before `connect` runs. Rotation never restarts the daemon under a turn: with nothing connected and a tracked turn still open, a connection that is not a `reattach` is refused with `turns-active` until the turn is recovered or abandoned. `disconnect(stop)` refuses new and queued connections, closes every live client (a `CodexLifecycleClient`), runs `stop`, and ends every tracked turn that is still open as `disconnected`.
- Turns. `createCodexActiveTurns` returns a `CodexActiveTurns` that follows each `CodexTrackableTurn` (a `CodexTurn` fits) as a `CodexTrackedTurn`. Each `settled` promise settles once with a `CodexTurnOutcome`: `finished` with the result, or `ended`. A turn whose client went away stays open until `recover(client)` calls `resumeActiveTurn` on its original thread (a turn the server no longer has, or one that answers as another thread, ends as `not-resumable`) or `abandon()` ends it. `recover(client, only?)` resolves with the `CodexTrackedTurn` of each turn it rejoined, so the caller that now owns a turn can end it. `CodexTrackedTurn.end()` ends one turn alone, as `abandoned`, once, for a caller that is done with a turn whose client has closed. `approvals(handlers)` holds each approval under the thread, turn, item, approval id and request id it names (`pendingApprovals` lists the `CodexPendingApproval` entries for a thread); a request asked again after a reattach shares the first answer, a finished turn releases its approvals, and a request that names no thread, turn or item is declined.
- Unknown values. `readCodexAccount` returns `unknown` for a `null` account, and `readCodexRateLimits` returns `unknown` for the refused read (-32600) instead of an error or a default; both return a `CodexReading`.

## Credentials, renewal and time limits

```ts
const client = await CodexAppServerClient.start({
  credential: { kind: 'plan-token', token: () => readTokenFromYourStore() },
});
// When the host has a renewed token (or a turn came back with isCredentialRejected(result)):
await client.restart();
```

- Credential. `credential: { kind: 'plan-token' | 'api-key', token }` runs Codex on a ChatGPT plan's access token or an OpenAI API key. The client asks `token` once for each child it starts and puts the answer only in that child's environment (`ACCESS_TOKEN` or `OPENAI_API_KEY`), never in its arguments, an error or a diagnostic: standard-error text and the exit error's tail show `[redacted]` for it. After `extraArguments` it adds `-c` overrides that select a custom provider (`openai_chatgpt_plan` or `openai_api_key`) reading that variable, so `extraArguments` that set `model_provider` or `model_providers.*` are a `TypeError`. A token function that throws, or returns an empty string or a non-string, fails `start` and `restart` with `CodexCredentialError` before any child starts. The host signs in and renews; the client never does.
- Codex home. With a credential and no `codexHome`, the client makes a new temporary directory as `CODEX_HOME` (so no user-level Codex configuration, MCP servers or sign-in reach the child), keeps it across restarts and removes it on close. A `codexHome` you pass must exist, becomes `CODEX_HOME` with or without a credential, and is never removed.
- Account. `client.readAccount()` and `client.readRateLimits()` return what Codex reports. With a credential supplied through the environment, `account` is `null` and `requiresOpenaiAuth` is `false`, and `readRateLimits()` rejects with `CodexRequestError` -32600: Codex does not know the account behind an environment token.
- Rejection. A rejected token surfaces as a `failed` turn whose `result` still resolves. `isCredentialRejected(result)` is true for a 401 (`"unauthorized"` or a `codexErrorInfo` variant with `httpStatusCode: 401`); renew the token and call `restart()`.
- Restart. `restart()` asks the token function again (before anything stops), starts a new child on the same `CODEX_HOME`, runs the handshake, ends the old child, and calls `thread/resume` for every thread the client routes. The same `CodexThread` objects keep working, `processId` and `server` name the current child, and `closed` settles only when the client ends. Turns and requests in flight on the old child end with `CodexRestartedError`; requests made while it runs go to the new child after the resumes; concurrent calls share one restart. A token function that fails rejects with `CodexCredentialError` and the old child keeps serving; a new child that fails its handshake ends the client with that error; a thread that cannot be resumed (Codex keeps no rollout for a thread that never ran a turn) fails alone with its `CodexRequestError`, after every thread was tried, and `restart` rejects with the first. `close()` during a restart rejects it with `CodexClientClosedError` and leaves no child. Resume sends only the thread id: the thread's cwd, model and approval settings are whatever Codex restores from its rollout.
- Time limits. `requestTimeoutMilliseconds` (default 60000) and `RequestOptions.timeoutMilliseconds` bound every request, `initialize` included; an unanswered request rejects with `CodexRequestTimeoutError`, its late response is dropped without a diagnostic, and the client stays usable. A value that is not a positive, finite number is a `TypeError`. A `turn.result` is not bound by it: a turn runs as long as Codex runs it. A request's limit starts when it is made and also covers any wait behind a restart. `restart()` gives the token function the same limit and rejects with `CodexCredentialError` (the timeout as its cause) when it has not settled, leaving the old child serving.

`bun packages/codex-app-server/scripts/live-check.ts --rejected-token < /dev/null` needs no account: it starts Codex on the token `invalid`, runs one turn, and exits 0 only when `isCredentialRejected` is true for it. `--plan-token-file <path>` and `--api-key-file <path>` run a real turn, `restart()`, and a second turn on the same thread with a credential read from that file; run them by hand.

## Protocol types

`src/protocol/` is the exact output of `codex app-server generate-ts` for the pinned release. Regenerate it, never edit it:

```sh
bun packages/codex-app-server/scripts/protocol.ts           # regenerate
bun packages/codex-app-server/scripts/protocol.ts --check   # fail when the installed binary generates something else
```

Run it by hand, and when the pin is raised. No package script, `bun run check`, `bun run validate` or `lint:guards` runs it.

`bun packages/codex-app-server/scripts/live-check.ts` performs one real turn against the installed Codex in a new empty temporary directory under a read-only sandbox, with every approval declined, prints the item types it saw, and confirms the real binary ends when its SIGKILLed parent's input closes. It needs a signed-in Codex and is not part of any test lane.

The suite runs against a scripted fake App Server (`src/fake-app-server.test-support.ts`), so CI needs no Codex install or account.
