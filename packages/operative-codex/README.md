# Operative Codex

`@lostgradient/operative-codex` gives an Operative agent a tool that hands work to Codex. The agent names a task and one of the directories the host registered; Codex works there and the tool returns its final message and the files it changed. It runs on Node and Bun, and nothing Cloudflare Workers can reach imports it.

```ts
import type { ChildApprovalGate, PeerCallJournal } from '@lostgradient/operative';
import { createCodexDelegationTool } from '@lostgradient/operative-codex';

declare const bureau: { childApprovals: ChildApprovalGate; peerCalls: PeerCallJournal };

const codex = createCodexDelegationTool({
  name: 'codex',
  directories: { app: '/srv/work/app', docs: '/srv/work/docs' },
  approvals: bureau.childApprovals,
  journal: bureau.peerCalls,
});
```

A file grants the tool in its `tools` and gates it in `approvals`, as for any tool. The model chooses a directory by name and never supplies a path: a name the host did not register returns `{ status: 'refused' }` and starts nothing.

## A call is a child run

- The call registers in the calling run's child registry (`durable: false`, id `codex-<uuid>`, the tool's name as its agent name) and announces `multiagent.child-workflow.started` on the run's child event emitter. It settles `completed`, `failed` or `aborted`, and the matching event follows.
- Codex runs under `workspace-write` and `approvalPolicy: 'untrusted'`. Each command or file change it asks to approve becomes a `human-wait` review of the parent run (`bureau.childApprovals`), decided by the run's owner. A turn waits for the answer for as long as it takes.
- Aborting the call, or `abortChild(id)`, sends `turn/interrupt`, waits up to five seconds for its answer (`interruptWaitMilliseconds`), and then closes the client whether Codex took the interrupt, refused it or never answered. The call settles its child as aborted, closes its open reviews as `canceled`, frees the directory and throws an `AbortError`.
- Each call starts its own Codex process, because approval handlers belong to a client. A directory is held for the length of a call: a second call into it returns `{ status: 'refused' }`.
- A progress message and one entry in `items` (at most 200, then `truncatedItems`) follow each completed item. Deltas, item starts and command output are never sent on. Everything the tool returns is untrusted.

## A crash leaves nothing unsettleable

With a run and an operation key, the call records its Codex thread in the journal (`bureau.peerCalls`) before it starts the turn. A replay of that call after a restart finds the record, starts no process, and throws `CodexDelegationInterruptedError` (code `CODEX_DELEGATION_INTERRUPTED`) naming the thread. It never resumes the thread and never sends the task again, because the first attempt may have changed files. The reviews of the dead process are gone with it.

## Sessions and children bound to one connection revision

`createBoundCodexSession` (a direct session) and `createBoundCodexChildRun` (delegated children) run Codex under one connection the host authorized, with no Bureau, Interborough or plugin in the way. They take a connection from `@lostgradient/model-connections`, a `ProviderAdmission` built from the host's own records, and a Codex runtime from `@lostgradient/codex-app-server`. Both examples below run in `src/standalone-examples.test-support.ts` against a fake daemon, and a test fails if that file or the entry point reaches an application or a plugin.

```ts
import { connectManagedCodex } from '@lostgradient/codex-app-server';
import type { CodexCatalogIdentity } from '@lostgradient/codex-app-server';
import type {
  AdmissionRequest,
  ModelConnection,
  ProviderAdmission,
} from '@lostgradient/model-connections';
import {
  createBoundCodexChildRun,
  createBoundCodexSession,
  createCodexRuntime,
} from '@lostgradient/operative-codex';

declare const admission: ProviderAdmission;
declare const connection: ModelConnection; // the revision the host authorized
declare const request: AdmissionRequest; // the claim, with the person's selection
declare const executable: string;
declare const codexHome: string;
declare const identify: () => Promise<CodexCatalogIdentity>;
declare const readToken: () => Promise<string>;

// The host owns the Codex home, its lifecycle, its open turns and the approval router.
const runtime = createCodexRuntime({
  home: codexHome,
  identify,
  connect: (mode, approvals) =>
    connectManagedCodex(
      {
        executable,
        codexHome,
        credential: { kind: 'plan-token', token: readToken },
        client: { approvals },
      },
      mode,
    ),
});
const shared = { admission, connection, request, account: 'work-account', runtime };
const approve = async () => 'decline' as const; // a person, or the host's policy

// Example one: a direct session. A second `send` resumes the first one's thread.
const session = createBoundCodexSession({ ...shared, directory: '/srv/work/app', approve });
const first = await session.send('List the failing tests.').settled;

// Example two: a delegated child in a directory the host named.
const children = createBoundCodexChildRun({
  ...shared,
  directories: { app: '/srv/work/app', docs: '/srv/work/docs' },
  approve,
});
const child = children.start({ task: 'Update the changelog.', directory: 'docs' });
const second = await child.settled;
```

### The binding

- Original revision: the descriptor and the claim are copied once, when the factory is created, and every later check admits that same claim again. A connection the host replaced is refused as `stale-revision`; a revoked one as `not-a-member` or another admission reason; a selection spent by a failed turn as `selection-blocked`. A run never follows a replacement to its new revision.
- Account and mode: `account` is the label the runtime's `identify()` reports for this connection (the same non-secret label as `AdmissionSnapshot.accountId`). The lifecycle connects only when the host's identity still names that account and the billing source the connection selects (`plan` with `plan` is a plan token, `api-key` with `api-key` is an API key). A daemon signed in as another account, or on an available API key, is refused as `identity-changed` and nothing connects. A client that reports another billing source is refused as `billing-mismatch`. The factory throws a `TypeError` that names a field, never a value, for a malformed, truncated or contradictory descriptor or claim, and for a connection Codex cannot run: a hosted runtime, a purpose other than `agent-harness`, or a mode other than a plan token or an API key.
- Rechecks: authorization is read before the connection, again immediately before the turn is created (through `admission.dispatch`, which records a failed start with the host as a stable code and spends the selection), once more after the turn exists, and again after a person answers an approval. A change after the turn started stops it (`turn/interrupt`) and ends the run as `refused`. `readEpoch` is the host's own authorization epoch; a run that began under one epoch ends as `epoch-changed` under another. Without `readEpoch`, a revocation the host records only in its epoch (with no change to the connection or its admission snapshot) goes unseen by a run already underway; pass it whenever the host keeps one.
- Approvals: `createCodexRuntime` wires the handlers every client must carry. An approval reaches `approve` only when it names the thread and turn of exactly one run; a request for another turn or thread, one that arrives after its run ended, and one answered after authorization changed are declined. The request carries the account, connection, revision, run (`childId`), thread and turn, and never a credential. After a reconnect the daemon asks a pending approval again and the host's turn registry gives it the first answer, so `approve` is asked once.
- Release: each connected client is closed once on every terminal path, including a run cancelled while its connection was still being made (the late client is closed on arrival), a client that ended by itself, and a host disconnect.

### Runs and outcomes

- `session.send(message)` and `children.start({ task, directory, signal })` return a `CodexRun` with `started`, `settled`, `lost`, `cancel()` and `reconnect()`. A session runs one turn at a time (`session-busy`); a child holds its directory until it ends (`directory-busy`), and a name the host did not register is `unknown-directory`. Every directory and option is copied before the first await.
- `settled` delivers exactly one `CodexRunOutcome`, after the client is released: `completed` (the last message, the changed files and at most 200 item summaries, never output), `failed` with a stable code (`reauthorize` for a rejected credential, `runtime-unavailable` when the process exited or the client was lost before a turn existed, `uncertain-completion` otherwise, and a turn stopped by something other than the run reports `transient`; never a provider's message), `cancelled`, `refused` with a `CodexRefusalReason` (and the thread and turn ids when a turn had started), or `ended`. A cancel or host disconnect while the turn is still being created records no failure with the host, and a turn that arrives late is stopped. Cancelling, a child exiting and the same event delivered twice settle once.
- A session survives a lost client: `lost` settles, and `reconnect()` rejoins the turn on its original thread through the lifecycle's `reattach` mode after authorization is read again, returning a `CodexReconnectResult`. A child fails at once instead. Cancelling a lost run ends it here; its turn stays with the daemon until the host rejoins or abandons it.
- Cancellation sends `turn/interrupt` once and waits for its answer for at most `interruptWaitMilliseconds` (five seconds) before it closes the client.

### Account limits

`codexQuotaOf(reading, observedAt)` turns a `readCodexRateLimits` reading into the quota `parseDiscoveryResponse` takes, or `undefined`. A refused read (an environment credential has no account), a malformed answer and a percentage outside 0 to 100 are `undefined`, which discovery reports as unknown, never zero and never unlimited. A used share of 100 percent is a measured zero.

### Exports

- `createBoundCodexSession`, `BoundCodexSession`, `BoundCodexSessionOptions`: the direct session.
- `createBoundCodexChildRun`, `BoundCodexChildRun`, `BoundCodexChildRunOptions`: delegated children.
- `createCodexRuntime`, `CodexRuntimeOptions`, `CodexHostRuntime`, `CodexRuntime`, `BoundCodexClient`, `BoundCodexThread`, `BoundCodexTurn`: the injected runtime and the client shape it needs (`CodexAppServerClient` fits).
- `CodexConnectionBindingOptions`, `CodexRefusalReason`: the shared options and the reasons a run is refused.
- `CodexRun`, `CodexRunOutcome`, `CodexReconnectResult`: a run and how it ends.
- `createCodexApprovalRouter`, `CodexApprovalRouter`, `CodexApprovalRoute`, `CodexApprovalRequest`, `CodexApprovalAnswer`: the router `createCodexRuntime` builds, for a host that wires its own lifecycle.
- `codexQuotaOf`: unknown-preserving quota.

The delegation tool and the Bureau session runner above are unchanged and keep their own checks until an application adopts these factories.
