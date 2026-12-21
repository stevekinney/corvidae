import { resolve as resolvePath } from 'node:path';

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

/** What `createBoundCodexChildRun` needs: the binding's options, the directories and a decider. */
export interface BoundCodexChildRunOptions extends CodexConnectionBindingOptions {
  /** The directories Codex may work in, by the name the caller gives, each an absolute path. */
  readonly directories: Readonly<Record<string, string>>;
  /** Decides each approval Codex asks; it never receives a credential. */
  readonly approve: (request: CodexApprovalRequest) => Promise<CodexApprovalAnswer>;
  /** Told of each completed item, once, as a summary. */
  readonly onItem?: (item: CodexItemSummary) => void;
  /** How long a cancel waits for Codex to answer `turn/interrupt`. Defaults to five seconds. */
  readonly interruptWaitMilliseconds?: number;
  /** The wait itself, replaceable by a test. */
  readonly interruptTimer?: InterruptTimer;
  /** Names a child. Defaults to `codex-<uuid>`. */
  readonly createId?: () => string;
}

/** Delegated Codex children under one authorized connection revision. */
export interface BoundCodexChildRun {
  /**
   * Starts one child: a new thread and one turn in the named directory, under the connection
   * revision this factory was created with. A name the host did not register, and a directory
   * another child holds, are refused without touching the host. `signal` cancels the child.
   */
  start(request: {
    readonly task: string;
    readonly directory: string;
    readonly signal?: AbortSignal;
  }): CodexRun;
}

/**
 * Delegated Codex children bound to one authorized connection revision. A child that loses its
 * client fails at once with `runtime-unavailable`; it is never rejoined on another account.
 */
export function createBoundCodexChildRun(options: BoundCodexChildRunOptions): BoundCodexChildRun {
  const { approve, onItem, interruptWaitMilliseconds, interruptTimer } = options;
  // Copied before anything awaits, own properties only: the host names the directories once.
  const directories = new Map<string, string>();
  for (const name of Object.keys(options.directories)) {
    const path = Object.hasOwn(options.directories, name) ? options.directories[name] : undefined;
    if (typeof path !== 'string' || path === '') {
      throw new TypeError(`The Codex directory "${name}" needs an absolute path.`);
    }
    directories.set(name, resolvePath(path));
  }
  const createId = options.createId ?? (() => `codex-${crypto.randomUUID()}`);
  const binding = createCodexConnectionBinding(options);
  const busy = new Set<string>();

  return {
    start(request) {
      const id = createId();
      const { task, directory: name, signal } = request;
      if (typeof task !== 'string' || task === '' || typeof name !== 'string') {
        throw new TypeError('A Codex child needs a task and a directory name.');
      }
      const directory = directories.get(name);
      if (directory === undefined) {
        return endedCodexRun(id, { status: 'refused', reason: 'unknown-directory' });
      }
      // A child that was cancelled before it began touches nothing and holds nothing.
      if (signal?.aborted === true) return endedCodexRun(id, { status: 'cancelled' });
      // Checked and taken in one step, with no await between them.
      if (busy.has(directory)) {
        return endedCodexRun(id, { status: 'refused', reason: 'directory-busy' });
      }
      busy.add(directory);
      const specification: CodexRunSpecification = {
        id,
        binding,
        input: task,
        thread: {
          parameters: { cwd: directory, sandbox: 'workspace-write', approvalPolicy: 'untrusted' },
        },
        recoverable: false,
        approve,
        onItem,
        interruptWaitMilliseconds,
        interruptTimer,
        onSettled: () => {
          busy.delete(directory);
        },
      };
      const run = startCodexRun(specification);
      if (signal !== undefined) {
        const cancel = (): void => void run.cancel();
        signal.addEventListener('abort', cancel, { once: true });
        void (async () => {
          await run.settled;
          signal.removeEventListener('abort', cancel);
        })();
      }
      return run;
    },
  };
}
