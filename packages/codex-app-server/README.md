# Codex App Server

`@lostgradient/codex-app-server` is a standalone client for OpenAI's Codex App Server. It starts `codex app-server` as a child process, speaks its JSON-RPC protocol over stdio, and gives a caller typed threads and turns. It uses `node:child_process` only, so it runs on Node 22 and Bun, and it depends on no other workspace.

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
  const thread = await client.startThread({ sandbox: 'read-only' });
  const turn = await thread.startTurn('Reply with the word ready.');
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
- Approvals. `approvals.commandExecution` and `approvals.fileChange` receive the typed request and return one of the decisions the pinned schema allows. A missing handler, a handler that throws, or a decision the schema does not allow is answered with `decline`; the last two are also reported. Other server requests are refused with a JSON-RPC method-not-found error and reported.
- Failure. A request or open turn ends with `CodexClientClosedError` when the caller closes the client (no interrupt is sent first), with `CodexProcessExitedError` when the child ends, and with `CodexLineLimitError` when a line passes `maxLineBytes` (8 MiB by default), which also closes the client.
- Diagnostics. A line that is not JSON, a message with neither `method` nor `id`, a response for an unknown id and a notification whose method the pinned protocol does not define (never routed, even for a live turn), a notification no thread or turn claims, and an early event no starting turn claims are skipped and reported through `onDiagnostic`, never thrown. A response to a request the caller already aborted is dropped without a report.
- Environment. The child gets exactly `environment`, or `PATH` and `HOME` only when none is passed; the host's environment is never inherited wholesale.
- Process ownership. The child leads its own process group; `close()` closes its input, sends SIGTERM to the group and sends SIGKILL after `terminationGraceMilliseconds`. The child is also ended when the parent exits or takes SIGTERM, SIGINT or SIGHUP, and when the parent is killed outright it ends because its input closes.

## Protocol types

`src/protocol/` is the exact output of `codex app-server generate-ts` for the pinned release. Regenerate it, never edit it:

```sh
bun packages/codex-app-server/scripts/protocol.ts           # regenerate
bun packages/codex-app-server/scripts/protocol.ts --check   # fail when the installed binary generates something else
```

Run it by hand, and when the pin is raised. No package script, `bun run check`, `bun run validate` or `lint:guards` runs it.

`bun packages/codex-app-server/scripts/live-check.ts` performs one real turn against the installed Codex in a new empty temporary directory under a read-only sandbox, with every approval declined, prints the item types it saw, and confirms the real binary ends when its SIGKILLed parent's input closes. It needs a signed-in Codex and is not part of any test lane.

The suite runs against a scripted fake App Server (`src/fake-app-server.test-support.ts`), so CI needs no Codex install or account.
