import type { ThreadStartParams } from '@lostgradient/codex-app-server';

import {
  endedCodexRun,
  startCodexRun,
  type CodexRun,
  type CodexRunSpecification,
} from './bound-codex-run.ts';
import type { CodexApprovalAnswer, CodexApprovalRequest } from './codex-approval-router.ts';
import {
  createCodexConnectionBinding,
  type CodexConnectionBindingOptions,
} from './codex-connection-binding.ts';
import type { CodexItemSummary } from './codex-items.ts';
import type { InterruptTimer } from './create-codex-delegation-tool.ts';

/** What `createBoundCodexSession` needs: the binding's options, a directory and a decider. */
export interface BoundCodexSessionOptions extends CodexConnectionBindingOptions {
  /** The directory Codex works in, an absolute path the host names. */
  readonly directory: string;
  /** The model Codex uses, when the host chooses one. */
  readonly model?: string;
  /** Developer instructions for the thread. */
  readonly instructions?: string;
  /** Decides each approval Codex asks; it never receives a credential. */
  readonly approve: (request: CodexApprovalRequest) => Promise<CodexApprovalAnswer>;
  /** Told of each completed item, once, as a summary. */
  readonly onItem?: (item: CodexItemSummary) => void;
  /** How long a cancel waits for Codex to answer `turn/interrupt`. Defaults to five seconds. */
  readonly interruptWaitMilliseconds?: number;
  /** The wait itself, replaceable by a test. */
  readonly interruptTimer?: InterruptTimer;
  /** Names a run. Defaults to `codex-session-<uuid>`. */
  readonly createId?: () => string;
}

/** A direct Codex session under one authorized connection revision. */
export interface BoundCodexSession {
  /** The thread the session's turns share, once its first turn has started. */
  readonly threadId: string | undefined;
  /**
   * Sends one message as a turn. A session runs one turn at a time: while one is open, another
   * `send` is refused as `session-busy` and touches nothing. Every turn is authorized again by the
   * host, under the connection revision the session was created with.
   */
  send(message: string): CodexRun;
}

/**
 * A direct Codex session bound to one authorized connection revision. The host's lifecycle, turn
 * registry and approval router are injected, so nothing here imports an application.
 */
export function createBoundCodexSession(options: BoundCodexSessionOptions): BoundCodexSession {
  // Copied before anything awaits: the caller owns the options it passed.
  const { directory, approve, onItem, interruptWaitMilliseconds, interruptTimer } = options;
  if (typeof directory !== 'string' || directory === '') {
    throw new TypeError('A Codex session needs a directory.');
  }
  const parameters: ThreadStartParams = {
    cwd: directory,
    sandbox: 'workspace-write',
    approvalPolicy: 'untrusted',
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.instructions === undefined ? {} : { developerInstructions: options.instructions }),
  };
  const createId = options.createId ?? (() => `codex-session-${crypto.randomUUID()}`);
  const binding = createCodexConnectionBinding(options);
  let threadId: string | undefined;
  let open = false;

  return {
    get threadId() {
      return threadId;
    },
    send(message) {
      if (typeof message !== 'string' || message === '') {
        throw new TypeError('A Codex turn needs a message.');
      }
      const id = createId();
      if (open) return endedCodexRun(id, { status: 'refused', reason: 'session-busy' });
      open = true;
      const specification: CodexRunSpecification = {
        id,
        binding,
        input: message,
        thread: { ...(threadId === undefined ? {} : { resume: threadId }), parameters },
        recoverable: true,
        approve,
        onItem,
        interruptWaitMilliseconds,
        interruptTimer,
        onSettled: () => {
          open = false;
        },
      };
      const run = startCodexRun(specification);
      void (async () => {
        const started = await run.started;
        if (started !== undefined) threadId = started.threadId;
      })();
      return run;
    },
  };
}
