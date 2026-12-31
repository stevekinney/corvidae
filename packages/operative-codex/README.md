# Operative Codex

`@lostgradient/operative-codex` gives an Operative agent a tool that hands work to Codex. The agent names a task and one of the directories the host registered; Codex works there and the tool returns its final message and the files it changed. It runs on Node and Bun, and nothing Cloudflare Workers can reach imports it.

## Workspace usage

Declare `"@lostgradient/operative-codex": "workspace:*"` in the consuming workspace's dependencies. The private package exports TypeScript source.

## The delegation tool

```ts
import type { ChildApprovalGate } from '@lostgradient/operative';
import type { PeerCallJournal } from '@lostgradient/operative/a2a';
import { createCodexDelegationTool } from '@lostgradient/operative-codex';

declare const bureau: { childApprovals: ChildApprovalGate; peerCalls: PeerCallJournal };

const codex = createCodexDelegationTool({
  name: 'codex',
  directories: { app: '/srv/work/app', docs: '/srv/work/docs' },
  approvals: bureau.childApprovals,
  journal: bureau.peerCalls,
});
```

The journal's type comes from `@lostgradient/operative/a2a`, whose declarations name `@a2a-js/sdk`. Nothing needs that SDK at run time, but a project that type-checks with `skipLibCheck: false` must install it as a development dependency.

A file grants the tool in its `tools` and gates it in `approvals`, as for any tool. The model chooses a directory by name and never supplies a path: a name the host did not register returns `{ status: 'refused' }` and starts nothing.

## A call is a child run

- The call registers in the calling run's child registry (`durable: false`, id `codex-<uuid>`, the tool's name as its agent name) and announces `multiagent.child-workflow.started` on the run's child event emitter. It settles `completed`, `failed` or `aborted`, and the matching event follows.
- Codex runs under `workspace-write` and `approvalPolicy: 'untrusted'`. Each command or file change it asks to approve becomes a `human-wait` review of the parent run (`bureau.childApprovals`), decided by the run's owner. A turn waits for the answer for as long as it takes.
- Aborting the call, or `abortChild(id)`, sends `turn/interrupt`, waits up to five seconds for its answer (`interruptWaitMilliseconds`), and then closes the client whether Codex took the interrupt, refused it or never answered. The call settles its child as aborted, closes its open reviews as `canceled`, frees the directory and throws an `AbortError`.
- Each call starts its own Codex process, because approval handlers belong to a client. A directory is held for the length of a call: a second call into it returns `{ status: 'refused' }`.
- A progress message and one entry in `items` (at most 200, then `truncatedItems`) follow each completed item. Deltas, item starts and command output are never sent on. Everything the tool returns is untrusted.

## A crash leaves nothing unsettleable

With a run and an operation key, the call records its Codex thread in the journal (`bureau.peerCalls`) before it starts the turn. A replay of that call after a restart finds the record, starts no process, and throws `CodexDelegationInterruptedError` (code `CODEX_DELEGATION_INTERRUPTED`) naming the thread. It never resumes the thread and never sends the task again, because the first attempt may have changed files. The reviews of the dead process are gone with it.

## Runners bound to one connection revision

`createCodexBoundStarts` holds the two runners above (`createCodexSessionRunner` for a direct session, `createCodexDelegationTool` for delegated children) to one connection the host authorized, with no Bureau, Interborough or plugin in the way. It does not add a second runner: it builds the `start`, `connectTurn` and `reconnectTurn` functions those runners already take, so each mode keeps its one runner path with its child registry, journal, child events and checkpoints. The binding takes a connection from `@lostgradient/model-connections`, a `ProviderAdmission` built from the host's own records, and a Codex runtime from `@lostgradient/codex-app-server`. Both examples below run in `src/standalone-examples.test-support.ts` against a fake daemon, and a test fails if that file or the entry point reaches an application or a plugin.

```ts
import { connectManagedCodex } from '@lostgradient/codex-app-server';
import type { CodexCatalogIdentity } from '@lostgradient/codex-app-server';
import type {
  AdmissionRequest,
  ModelConnection,
  ProviderAdmission,
} from '@lostgradient/model-connections';
import type { ChildApprovalGate } from '@lostgradient/operative';
import type { PeerCallJournal } from '@lostgradient/operative/a2a';
import {
  createCodexBoundStarts,
  createCodexConnectionBinding,
  createCodexDelegationTool,
  createCodexRuntime,
  createCodexSessionRunner,
} from '@lostgradient/operative-codex';

declare const admission: ProviderAdmission;
declare const connection: ModelConnection; // the revision the host authorized
declare const request: AdmissionRequest; // the claim, with the person's selection
declare const executable: string;
declare const codexHome: string;
declare const identify: () => Promise<CodexCatalogIdentity>;
declare const readToken: () => Promise<string>;
declare const readEpoch: () => Promise<string | number>; // the host's authorization epoch
declare const approvals: ChildApprovalGate;
declare const journal: PeerCallJournal;

// The host owns the Codex home, its lifecycle, its open turns and the approval router.
const runtime = createCodexRuntime({
  home: codexHome,
  identify,
  connect: (mode, handlers) =>
    connectManagedCodex(
      {
        executable,
        codexHome,
        credential: { kind: 'plan-token', token: readToken },
        client: { approvals: handlers },
      },
      mode,
    ),
});
const binding = createCodexConnectionBinding({
  admission,
  connection,
  request,
  account: 'work-account',
  runtime,
  readEpoch,
});
const bound = createCodexBoundStarts({ binding });

// Example one: a direct session. Each turn the runner runs is held to the binding.
const session = createCodexSessionRunner({
  directory: '/srv/work/app',
  model: 'gpt-5-codex',
  client: { codexHome },
  start: bound.start,
  connectTurn: bound.start,
  reconnectTurn: bound.reconnect,
});

// Example two: a delegated child in a directory the host named.
const delegate = createCodexDelegationTool({
  name: 'codex',
  directories: { app: '/srv/work/app', docs: '/srv/work/docs' },
  approvals,
  journal,
  start: bound.start,
});
```

### What a direct session asks about

- `ownFolders`: the folders of the host's own, from `createOwnFolders`. A change that lands in one is asked about whatever `approvals` says, and is never offered for the rest of the chat. Neither is a command when the agent's folder or the folder it runs in overlaps one. The question then carries `hostFolder: true`, or `hostFolder: 'unknown'` when the folders cannot be read. `createOwnFolders` takes a function that lists the folders and reads them again for each question, following links, also one whose target does not exist yet; `holds(path)` says whether a file lands in one, and `overlaps(directory)` whether a working folder is, contains or lies inside one. The place of each link on the way to one counts in both.
- `rememberedAnswers`: the answers a person gave for the rest of a chat, which the host keeps for as long as it likes and gives to each runner it makes. A file change covers the working folder, and a command covers that exact command in that folder with the reason Codex gave. The runner tells Codex to accept one request at a time, and asks `approvals.mayRemember` each time before it uses or offers an answer.

### The binding

- Original revision: the descriptor and the claim are copied once, when the binding is created, and every later check admits that same claim again. A connection the host replaced is refused as `stale-revision`; a revoked one as `not-a-member` or another admission reason; a selection spent by a failed turn as `selection-blocked`. A call never follows a replacement to its new revision. A refusal is a `CodexConnectionRefusedError` that carries a `CodexRefusalReason` and never a provider's message.
- Account and mode: `account` is the label the runtime's `identify()` reports for this connection (the same non-secret label as `AdmissionSnapshot.accountId`). The lifecycle connects only when the host's identity still names that account and the billing source the connection selects (`plan` with `plan` is a plan token, `api-key` with `api-key` is an API key). A daemon signed in as another account, or on an available API key, is refused as `identity-changed` and nothing connects. A client that reports another billing source is refused as `billing-mismatch`. The binding throws a `TypeError` that names a field, never a value, for a malformed, truncated or contradictory descriptor or claim, a missing `readEpoch`, and a connection Codex cannot run: a hosted runtime, a purpose other than `agent-harness`, or a mode other than a plan token or an API key.
- Epoch: `readEpoch` is required. It is the host's own authorization epoch for this principal, workspace and connection, and the binding reads it once, when it is created and so authorized. Every later check compares against that one epoch: a send (even the first, if the epoch moved after the binding was built), a thread, a turn, an approval answer and a reconnect. A change is refused as `epoch-changed`, and no call re-baselines it. An epoch that cannot be read at creation leaves every check refused as `authority-unavailable`; the host creates another binding.
- Rechecks: authorization is read when the client is opened, before a thread is started or resumed, immediately before the turn is created (through `admission.dispatch`, which records a failed start with the host as a stable code and spends the selection), once more after the turn exists, after a person answers an approval, before each follow-up message is steered into the turn, and on both sides of a reconnect. A change after the turn started stops it (`turn/interrupt`) and ends the call with the refusal; a refused call stays refused even if the host goes back.
- Failures after the start: the admitted operation stays open until the turn settles, so a turn that fails later (a rejected credential as `reauthorize`, a failed or rejected result as `uncertain-completion`, a turn something else stopped as `transient`) is recorded with the host, and spends the selection, before the turn settles for the runner. A person's cancel, a refusal, and a client that went away record nothing. A rejoined turn is held the same way.
- Approvals: `createCodexRuntime` wires the handlers every client must carry. An approval reaches the runner's own handlers only when it names the thread and turn of exactly one call; a request for another turn or thread, one that arrives after its call ended, and one answered after authorization changed are declined. Nothing in an approval names a credential. After a lost client the call's route stays open and the daemon's repeated ask shares the first answer, so a person is asked once and the answer returns only to the original turn.
- Release: each connected client is closed once on every terminal path, including a call cancelled while its connection was still being made (the late client is closed on arrival), a client that ended by itself, and a host disconnect. A turn that arrives after its call ended is stopped while its client still exists, and a cancel or disconnect during turn creation records no failure with the host.
- Reconnect: `reconnect` rejoins only the saved thread and turn, through the host's turn registry, so another lost turn is neither asked about nor ended. The call that rejoined a turn owns its tracked record and ends it when the call ends, so a rejoined turn whose interrupt fails does not make the next start refuse as `turns-active`. `createCodexRuntime` gives every connection its own approval wrapper, so a late `resolved` from a replaced client cannot clear what its replacement holds.

### Account limits

`codexQuotaOf(reading, observedAt)` turns a `readCodexRateLimits` reading into the quota `parseDiscoveryResponse` takes, or `undefined`. A refused read (an environment credential has no account), a known answer with no value, a malformed answer and a percentage outside 0 to 100 are `undefined`, which discovery reports as unknown, never zero and never unlimited. A used share of 100 percent is a measured zero.

### Exports

- `createCodexConnectionBinding`, `CodexConnectionBinding`, `CodexConnectionBindingOptions`, `CodexRefusalReason`: the binding and the reasons a call is refused.
- `createCodexBoundStarts`, `CodexBoundStarts`, `CodexBoundStartsOptions`: the functions that hold the two runners to a binding.
- `createCodexRuntime`, `CodexRuntimeOptions`, `CodexHostRuntime`, `CodexRuntime`, `BoundCodexClient`, `BoundCodexThread`, `BoundCodexTurn`: the injected runtime and the client shape it needs (`CodexAppServerClient` fits).
- `createCodexApprovalRouter`, `CodexApprovalRouter`, `CodexApprovalRoute`: the router `createCodexRuntime` builds, for a host that wires its own lifecycle.
- `CodexConnectionRefusedError`: a call the host no longer authorizes.
- `codexQuotaOf`: unknown-preserving quota.

Without these functions the runners run exactly as before. Interborough runs its direct and delegated turns through them.
