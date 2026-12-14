# Operative Codex

`@lostgradient/operative-codex` gives an Operative agent a tool that hands work to Codex. The agent names a task and one of the directories the host registered; Codex works there and the tool returns its final message and the files it changed. It runs on Node and Bun, and nothing Cloudflare Workers can reach imports it.

```ts
import { createCodexDelegationTool } from '@lostgradient/operative-codex';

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
