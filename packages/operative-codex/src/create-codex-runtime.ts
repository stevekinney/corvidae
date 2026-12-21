import {
  createCodexActiveTurns,
  createCodexHostLifecycle,
  type CodexActiveTurns,
  type CodexApprovalHandlers,
  type CodexBilling,
  type CodexCatalogIdentity,
  type CodexConnectMode,
  type CodexHostLifecycle,
} from '@lostgradient/codex-app-server';

import { createCodexApprovalRouter } from './codex-approval-router.ts';
import type { BoundCodexClient, CodexRuntime } from './codex-connection-binding.ts';

/** What `createCodexRuntime` needs from a standalone host. */
export interface CodexRuntimeOptions<Client extends BoundCodexClient> {
  /** The Codex home this runtime owns. A second live runtime on it in one process is refused. */
  readonly home: string;
  /** The account, credential revision, billing source and executable right now. Asked on every connection. */
  readonly identify: () => Promise<CodexCatalogIdentity>;
  /**
   * Starts or rejoins a client (`connectManagedCodex` fits). Give the client `approvals`: they route
   * each approval to the run that owns its thread and turn.
   */
  readonly connect: (
    mode: CodexConnectMode,
    approvals: CodexApprovalHandlers,
    identity: {
      readonly billing: CodexBilling;
      readonly executableVersion: string;
      readonly home: string;
    },
  ) => Promise<Client>;
  /** The Codex release the host pins. Defaults to the one `@lostgradient/codex-app-server` pins. */
  readonly release?: string;
}

/** A standalone host's runtime, with the handlers its clients need and the way to free its home. */
export interface CodexHostRuntime<Client extends BoundCodexClient> extends CodexRuntime {
  /** The lifecycle that owns the Codex home. */
  readonly lifecycle: CodexHostLifecycle<Client>;
  /** The registry of open turns. */
  readonly turns: CodexActiveTurns;
  /** The approval handlers every client of this runtime must be started with. */
  readonly approvalHandlers: CodexApprovalHandlers;
  /** Frees the home so another runtime can own it. */
  dispose(): void;
}

/**
 * Wires the pieces a standalone host owns, in the one way that keeps approvals bound to their
 * turns: a lifecycle that owns the Codex home, a turn registry, and an approval router whose
 * handlers pass through the registry so a request asked again after a reattach shares its first
 * answer. Pass the result to `createBoundCodexSession` or `createBoundCodexChildRun` as `runtime`.
 */
export function createCodexRuntime<Client extends BoundCodexClient>(
  options: CodexRuntimeOptions<Client>,
): CodexHostRuntime<Client> {
  const turns = createCodexActiveTurns();
  const approvals = createCodexApprovalRouter();
  const approvalHandlers = turns.approvals(approvals.handlers);
  const lifecycle = createCodexHostLifecycle<Client>({
    home: options.home,
    identify: options.identify,
    turns,
    connect: (mode, identity) => options.connect(mode, approvalHandlers, identity),
    ...(options.release === undefined ? {} : { release: options.release }),
  });
  return { lifecycle, turns, approvals, approvalHandlers, dispose: () => lifecycle.dispose() };
}
