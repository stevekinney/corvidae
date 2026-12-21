import type { CodexApprovalHandlers } from '@lostgradient/codex-app-server';

/** The answer a person or policy gives to one approval Codex asked. */
export type CodexApprovalAnswer = 'accept' | 'decline' | 'cancel';

/**
 * What an approval carries to the host: who asked, for which connection revision, and what. It names
 * no credential and no daemon detail, so a review surface can show it and a log can keep it.
 */
export interface CodexApprovalRequest {
  /** The non-secret account label the run started under. */
  readonly account: string;
  readonly connectionId: string;
  /** The connection revision the run started under. */
  readonly revision: number;
  /** The run (a direct turn or a delegated child) the approval belongs to. */
  readonly childId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly requestId: string;
  readonly action: 'command' | 'file-change';
  readonly command?: string;
  readonly cwd?: string;
  readonly reason?: string;
  readonly fileCount?: number;
  readonly files?: readonly { readonly path: string; readonly diff: string }[];
}

/** What a route hands the host: the request without the fields the route itself supplies. */
export type CodexRoutedApproval = Pick<
  CodexApprovalRequest,
  | 'threadId'
  | 'turnId'
  | 'requestId'
  | 'action'
  | 'command'
  | 'cwd'
  | 'reason'
  | 'fileCount'
  | 'files'
>;

export interface CodexApprovalRoute {
  /** Names the turn this route serves. Requests that name another turn are declined. */
  bindTurn(turnId: string): void;
  /** Ends the route: waiting and later requests are declined. Safe to call again. */
  release(): void;
  readonly released: boolean;
}

export interface CodexApprovalRouter {
  /**
   * The handlers the host gives its Codex clients (through `CodexActiveTurns.approvals`). A request
   * that names no registered thread, or a turn other than the one its route is bound to, is declined
   * and asks nobody.
   */
  readonly handlers: CodexApprovalHandlers;
  /**
   * Routes the approvals of one thread to `decide`. Returns `undefined` when a route for the thread
   * is already open: one thread has one running turn.
   */
  register(
    threadId: string,
    decide: (request: CodexRoutedApproval) => Promise<CodexApprovalAnswer>,
  ): CodexApprovalRoute | undefined;
}

interface Registered {
  readonly decide: (request: CodexRoutedApproval) => Promise<CodexApprovalAnswer>;
  readonly turn: PromiseWithResolvers<string | undefined>;
  released: boolean;
}

/**
 * Routes each approval a Codex client asks to the one run that owns its thread and turn. The host
 * builds one router next to its `CodexActiveTurns` and passes `router.handlers` to
 * `turns.approvals`; every run registers its thread here, so an approval answers only the turn that
 * asked it, whichever client carries the request.
 */
export function createCodexApprovalRouter(): CodexApprovalRouter {
  const routes = new Map<string, Registered>();

  async function route(
    threadId: unknown,
    turnId: unknown,
    request: (registered: Registered) => CodexRoutedApproval,
  ): Promise<CodexApprovalAnswer> {
    if (typeof threadId !== 'string' || typeof turnId !== 'string') return 'decline';
    const registered = routes.get(threadId);
    if (registered === undefined) return 'decline';
    // A request can arrive before the run has the turn it started; it waits for the answer to that.
    const bound = await registered.turn.promise;
    if (registered.released || bound === undefined || bound !== turnId) return 'decline';
    const answer = await registered.decide(request(registered));
    return registered.released ? 'decline' : answer;
  }

  const handlers: CodexApprovalHandlers = {
    commandExecution: (params, { requestId }) =>
      route(params.threadId, params.turnId, () => ({
        threadId: params.threadId,
        turnId: params.turnId,
        requestId: String(requestId),
        action: 'command',
        ...(params.command == null ? {} : { command: params.command }),
        ...(params.cwd == null ? {} : { cwd: String(params.cwd) }),
        ...(params.reason == null ? {} : { reason: params.reason }),
      })),
    fileChange: (params, { requestId, fileChange }) =>
      route(params.threadId, params.turnId, () => ({
        threadId: params.threadId,
        turnId: params.turnId,
        requestId: String(requestId),
        action: 'file-change',
        ...(params.grantRoot == null ? {} : { cwd: params.grantRoot }),
        ...(params.reason == null ? {} : { reason: params.reason }),
        ...(fileChange === undefined
          ? {}
          : {
              fileCount: fileChange.fileCount,
              files: fileChange.changes.map(({ path, diff }) => ({ path, diff })),
            }),
      })),
  };

  return {
    handlers,
    register(threadId, decide) {
      if (routes.has(threadId)) return undefined;
      const registered: Registered = {
        decide,
        turn: Promise.withResolvers<string | undefined>(),
        released: false,
      };
      routes.set(threadId, registered);
      return {
        get released() {
          return registered.released;
        },
        bindTurn: (turnId) => registered.turn.resolve(turnId),
        release() {
          if (registered.released) return;
          registered.released = true;
          registered.turn.resolve(undefined);
          // A later run on the same thread may already own the entry; only this route's own goes.
          if (routes.get(threadId) === registered) routes.delete(threadId);
        },
      };
    },
  };
}
