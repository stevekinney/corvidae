import {
  CODEX_WORKSPACE_SANDBOX_POLICY,
  type CodexAppServerClient,
  type CodexAppServerOptions,
  type CodexApprovalHandlers,
  type CodexThread,
  type CodexTurn,
} from '@lostgradient/codex-app-server';
import type {
  ChildApprovalDecision,
  ExternalRunner,
  ExternalTurnEvent,
  ExternalTurnInput,
  JSONValue,
} from '@lostgradient/operative';
import { realpath } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

import { sessionToolOf, sessionToolStartOf } from './codex-items.ts';
import { codexBillingSource, type CodexClientPort } from './codex-ports.ts';
import { fileChangeScope } from './file-change-scope.ts';
import type { OwnFolders } from './own-folders.ts';

type SessionClient = Pick<
  CodexAppServerClient,
  'startThread' | 'resumeThread' | 'forkThread' | 'close'
>;
type TurnPort = Pick<
  CodexTurn,
  'id' | 'result' | 'steer' | 'interrupt' | typeof Symbol.asyncIterator
>;
type ThreadPort = Pick<CodexThread, 'id'> & {
  startTurn(...arguments_: Parameters<CodexThread['startTurn']>): Promise<TurnPort>;
};

type SessionConnection = Omit<SessionClient, 'startThread' | 'resumeThread' | 'forkThread'> & {
  /** Who the host said this client bills, when it did. */
  readonly billing?: CodexClientPort['billing'];
  startThread(...arguments_: Parameters<SessionClient['startThread']>): Promise<ThreadPort>;
  resumeThread(...arguments_: Parameters<SessionClient['resumeThread']>): Promise<ThreadPort>;
  forkThread(
    ...arguments_: Parameters<SessionClient['forkThread']>
  ): Promise<Pick<ThreadPort, 'id'>>;
};

export interface CodexSessionRunnerOptions {
  readonly directory: string;
  readonly model: string;
  readonly instructions?: string;
  /**
   * What is put to a person. `commands-only` accepts a file change unasked when every file it
   * touches is inside `directory` and not in `.git`, `.codex`, `.agents`, `.aws` or one of
   * `ownFolders`, and asks about the rest.
   */
  readonly approvals?: 'commands-and-file-changes' | 'commands-only';
  /**
   * The folders the host keeps its own files in. A change that lands in one is asked about each
   * time, whoever began the run and whatever was allowed for the rest of the chat, and so is a
   * command when `directory` or the folder it runs in is, contains or lies inside one.
   */
  readonly ownFolders?: OwnFolders;
  /**
   * What a person allowed for the rest of a chat: file changes inside the folder, or a command. The
   * host keeps it, and Codex is told to accept one request at a time, so that
   * `approvals.mayRemember` is asked before each use. A host that makes a new runner for the same
   * agent passes the same set to each, and keeps it in memory only, so a new host asks again. Left
   * out, the runner keeps its own.
   */
  readonly rememberedAnswers?: Set<string>;
  /** Use a persistent, host-owned Codex home so a new process can reopen the thread. */
  readonly client: Omit<CodexAppServerOptions, 'approvals' | 'cwd'> & {
    readonly codexHome: string;
  };
  readonly start: (options: CodexAppServerOptions) => Promise<SessionConnection>;
  /** When supplied, regular turns attach to a host-owned daemon. Forks still use a fresh client. */
  readonly connectTurn?: (options: CodexAppServerOptions) => Promise<SessionConnection>;
  /** Opens an existing daemon connection for a saved, still-active turn. */
  readonly reconnectTurn?: (options: CodexAppServerOptions) => Promise<{
    resumeActiveTurn(
      ...arguments_: Parameters<CodexAppServerClient['resumeActiveTurn']>
    ): Promise<TurnPort | undefined>;
    close(): Promise<void>;
  }>;
}

function threadIdOf(state: JSONValue | undefined): string | undefined {
  if (state === undefined) return undefined;
  if (state !== null && typeof state === 'object' && Object.hasOwn(state, 'threadId')) {
    const threadId: unknown = Reflect.get(state, 'threadId');
    if (typeof threadId === 'string' && threadId !== '') return threadId;
  }
  throw new Error('The saved Codex thread identifier is invalid.');
}

/** Who the saved turn bills, or `undefined` for a checkpoint that does not say. */
function savedBilling(state: JSONValue | undefined): CodexClientPort['billing'] {
  const billing: unknown =
    typeof state === 'object' && state !== null ? Reflect.get(state, 'billing') : undefined;
  return billing === 'plan-token' || billing === 'api-key' ? billing : undefined;
}

type ApprovalInput = Parameters<ExternalTurnInput['approvals']['request']>[0];
type ReviewReceipt = { outcome: 'approve' | 'deny'; surface: 'chat' | 'reviews'; at: number };
/** What a person is shown of a file change. It never says whether every file is known. */
interface FilePreview {
  readonly fileCount: number;
  readonly changes: NonNullable<ApprovalInput['changes']>;
}

const savedFilePreview = z.object({
  requestId: z.string(),
  fileCount: z.number().int().nonnegative(),
  changes: z
    .array(
      z.object({
        path: z.string(),
        diff: z.string(),
        movePath: z.string().optional(),
        kind: z.enum(['add', 'delete']).optional(),
      }),
    )
    .max(32),
});

function recoverFilePreviews(state: JSONValue | undefined): Map<string, FilePreview> {
  const files =
    typeof state === 'object' && state !== null ? Reflect.get(state, 'files') : undefined;
  const parsed = z.array(savedFilePreview).max(16).safeParse(files);
  return new Map(
    parsed.success ? parsed.data.map(({ requestId, ...preview }) => [requestId, preview]) : [],
  );
}

/**
 * The key a remembered answer is kept under: the chat, and the folder `directory` leads to now.
 * `undefined` for a turn that has no chat, or whose run may use no remembered answer.
 */
async function rememberingChat(
  { sessionId, approvals }: ExternalTurnInput,
  directory: string,
): Promise<string | undefined> {
  if (sessionId === undefined) return undefined;
  try {
    if ((await approvals.mayRemember?.()) === false) return undefined;
    return JSON.stringify([sessionId, await realpath(directory)]);
  } catch {
    return undefined;
  }
}

type CommandRequest = Parameters<NonNullable<CodexApprovalHandlers['commandExecution']>>[0];

/**
 * Whether a command in one of `folders` can write to a folder of the host's own, or `undefined`
 * when nobody can tell.
 */
async function reachesOwnFolder(
  ownFolders: Pick<OwnFolders, 'overlaps'> | undefined,
  folders: ReadonlySet<string>,
): Promise<boolean | undefined> {
  if (ownFolders === undefined) return false;
  try {
    const found = await Promise.all([...folders].map((folder) => ownFolders.overlaps(folder)));
    return found.includes(true);
  } catch {
    return undefined;
  }
}

/**
 * The key a remembered command is kept under: the chat, the exact command, the folder it runs in
 * and how it runs. Codex gives a reason when a command asks for more than its sandbox, so an answer
 * covers only the reason it was asked with. `undefined` for a request nobody can allow for the rest
 * of a chat.
 */
async function rememberingCommand(
  input: ExternalTurnInput,
  directory: string,
  { kind, command, cwd, environmentId, approvalId, reason, networkApprovalContext }: CommandRequest,
): Promise<string | undefined> {
  if (kind !== 'command' || command == null || networkApprovalContext != null) return undefined;
  const chat = await rememberingChat(input, directory);
  if (chat === undefined) return undefined;
  try {
    const folder = await realpath(cwd ?? directory);
    return JSON.stringify([
      chat,
      command,
      folder,
      environmentId,
      approvalId == null,
      reason ?? null,
    ]);
  } catch {
    return undefined;
  }
}

function approvalsFor(
  input: ExternalTurnInput,
  {
    approvals: mode,
    directory,
    ownFolders,
  }: Pick<CodexSessionRunnerOptions, 'approvals' | 'directory' | 'ownFolders'>,
  rememberedAnswers: Set<string>,
  forwardDenial: (reason: string) => Promise<void>,
  beforeReview: (request: ApprovalInput) => Promise<void>,
  restoreFile: (id: string) => FilePreview | undefined,
  recordDecision: (itemId: string, decision: ChildApprovalDecision) => void,
  afterReview: (requestId: string) => void,
): CodexApprovalHandlers {
  /** Asks a person, and keeps under `remembered` what they allow for the rest of the chat. */
  async function decide(request: ApprovalInput, itemId: string, remembered: string | undefined) {
    await beforeReview(request);
    const gate = input.approvals;
    if (gate.requestDecision === undefined) {
      const outcome = await gate.request(request);
      return outcome === 'approve' ? 'accept' : outcome === 'deny' ? 'decline' : 'cancel';
    }
    const decision = await gate.requestDecision(request);
    recordDecision(itemId, decision);
    if (decision.outcome === 'deny') {
      const reason = decision.reason?.trim();
      if (reason) await forwardDenial(reason);
      return 'decline';
    }
    if (decision.outcome === 'closed') return 'cancel';
    if (decision.remember === true && remembered !== undefined) rememberedAnswers.add(remembered);
    // For this request alone. The host keeps an answer for the chat and asks before each use of it.
    return 'accept';
  }

  return {
    resolved: (id) => afterReview(String(id)),
    async commandExecution(request, { requestId }) {
      const program = request.proposedExecpolicyAmendment?.[0];
      // The sandbox lets a command write to the agent's folder, wherever in it the command runs.
      const inOwn = await reachesOwnFolder(
        ownFolders,
        new Set([directory, request.cwd ?? directory]),
      );
      const remembered =
        inOwn !== false || program === undefined || program === ''
          ? undefined
          : await rememberingCommand(input, directory, request);
      if (remembered !== undefined && rememberedAnswers.has(remembered)) return 'accept';
      return decide(
        {
          protocol: 'codex',
          requestId: String(requestId),
          requestedAt: request.startedAtMs,
          action: 'command',
          rememberScope:
            remembered === undefined || program === undefined
              ? undefined
              : { kind: 'command', program },
          hostFolder: inOwn === undefined ? 'unknown' : inOwn || undefined,
          command: request.command ?? undefined,
          cwd: request.cwd ?? undefined,
          reason: request.reason ?? undefined,
          prompt: `Codex asks to run ${request.command ?? 'a command'}`,
          signal: input.signal,
        },
        request.itemId,
        remembered,
      );
    },
    async fileChange(request, { requestId, fileChange }) {
      // Only the live preview decides; a stored one is shown to the person.
      const scope = await fileChangeScope(directory, fileChange, ownFolders);
      const free = scope === 'free' && request.grantRoot == null;
      if (free && mode === 'commands-only') return 'accept';
      const chat = free ? await rememberingChat(input, directory) : undefined;
      // The host keeps the answer for the chat and looks at each later change itself.
      if (chat !== undefined && rememberedAnswers.has(chat)) return 'accept';
      const shown = fileChange ?? restoreFile(String(requestId));
      return decide(
        {
          protocol: 'codex',
          requestId: String(requestId),
          requestedAt: request.startedAtMs,
          action: 'file-change',
          rememberScope: chat === undefined ? undefined : { kind: 'file-change' },
          cwd: directory,
          changes: shown?.changes,
          fileCount: shown?.fileCount,
          insideFolder: scope === 'unknown' ? undefined : true,
          hostFolder: scope === 'own' ? true : scope === 'maybe-own' ? 'unknown' : undefined,
          grantRoot: request.grantRoot ?? undefined,
          reason: request.reason ?? undefined,
          prompt: 'Codex asks to change files',
          signal: input.signal,
        },
        request.itemId,
        chat,
      );
    },
  };
}

/** Steer only the addressed live turn. Closing its lifetime cancels the next read or RPC. */
async function steer(turn: TurnPort, input: ExternalTurnInput, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    await input.claimInput(async (message) => {
      if (signal.aborted) return false;
      try {
        await turn.steer(message, { signal });
        return true;
      } catch (error) {
        if (signal.aborted) return false;
        throw error;
      }
    });
    await delay(250, undefined, { signal });
  }
}

/** Runs one Bureau turn in Codex, reopening the stored thread with a fresh process credential. */
export function createCodexSessionRunner(options: CodexSessionRunnerOptions): ExternalRunner {
  const {
    directory,
    model,
    instructions,
    client: configuration,
    start,
    connectTurn = start,
    rememberedAnswers = new Set<string>(),
  } = options;

  const threadOptions = {
    cwd: directory,
    model,
    approvalPolicy: 'untrusted' as const,
    ...(instructions === undefined ? {} : { developerInstructions: instructions }),
  };
  async function* runTurn(
    input: ExternalTurnInput,
    recovery?: JSONValue,
  ): AsyncIterable<ExternalTurnEvent> {
    const id = threadIdOf(recovery ?? input.state);
    const activeTurnId: unknown =
      recovery !== undefined && recovery !== null && typeof recovery === 'object'
        ? Reflect.get(recovery, 'activeTurnId')
        : undefined;
    if (
      recovery !== undefined &&
      (id === undefined ||
        typeof activeTurnId !== 'string' ||
        activeTurnId === '' ||
        typeof recovery !== 'object' ||
        recovery === null ||
        Reflect.get(recovery, 'directory') !== directory ||
        Reflect.get(recovery, 'model') !== model)
    ) {
      throw new Error('The saved Codex active turn is invalid.');
    }
    input.signal.throwIfAborted();
    const activeTurn = Promise.withResolvers<{ threadId: string; turn: TurnPort } | undefined>();
    const pendingReviews = new Set<string>();
    const filePreviews = recoverFilePreviews(recovery);
    const decisions = new Map<string, ReviewReceipt>();
    let billing = savedBilling(recovery);
    // COR-3643: a saved turn was sent, and billed, whether or not this process can rejoin it. The
    // process that sent it saved who it billed; the connection of this one did not send it.
    if (recovery !== undefined) yield { type: 'call', billing: codexBillingSource(billing) };
    let checkpointWrite = Promise.resolve();
    let checkpointFailure: unknown;
    let denialNoteFailed = false;
    const connection: CodexAppServerOptions = {
      ...configuration,
      cwd: directory,
      approvals: approvalsFor(
        input,
        options,
        rememberedAnswers,
        async (reason) => {
          try {
            const active = await activeTurn.promise;
            if (active === undefined || input.signal.aborted) return;
            const signal = AbortSignal.any([input.signal, AbortSignal.timeout(3_000)]);
            await active.turn.steer(`Approval denied. The operator’s reason: ${reason}`, {
              signal,
            });
          } catch {
            // Never trade a definite denial for an error response to the approval request.
            denialNoteFailed = true;
          }
        },
        async (request) => {
          if (input.checkpoint === undefined) return;
          const first = pendingReviews.size === 0;
          pendingReviews.add(request.requestId);
          const { changes, fileCount } = request;
          const hasPatch = changes !== undefined && fileCount !== undefined;
          if (hasPatch && filePreviews.size < 16) {
            filePreviews.set(request.requestId, { fileCount, changes });
          }
          if (first || hasPatch) {
            checkpointWrite = checkpointWrite.then(async () => {
              const active = await activeTurn.promise;
              if (active === undefined) throw new Error('Codex did not open the active turn.');
              return input.checkpoint?.({
                threadId: active.threadId,
                activeTurnId: active.turn.id,
                directory,
                model,
                ...(billing === undefined ? {} : { billing }),
                files: [...filePreviews].map(([requestId, preview]) => ({
                  requestId,
                  fileCount: preview.fileCount,
                  changes: preview.changes.map(({ path, diff, movePath, kind }) => ({
                    path,
                    diff,
                    ...(movePath === undefined ? {} : { movePath }),
                    ...(kind === undefined ? {} : { kind }),
                  })),
                })),
              });
            });
          }
          await checkpointWrite;
        },
        (requestId) => filePreviews.get(requestId),
        (itemId, decision) => {
          if (
            decision.outcome === 'closed' ||
            decision.decisionSurface === undefined ||
            decision.decidedAt === undefined
          )
            return;
          decisions.set(itemId, {
            outcome: decision.outcome,
            surface: decision.decisionSurface,
            at: decision.decidedAt,
          });
        },
        (requestId) => {
          filePreviews.delete(requestId);
          if (!pendingReviews.delete(requestId) || pendingReviews.size !== 0) return;
          checkpointWrite = checkpointWrite
            .then(() => input.checkpoint?.(undefined))
            .catch((error: unknown) => {
              checkpointFailure = error;
            });
        },
      ),
    };
    const attached =
      recovery !== undefined && options.reconnectTurn !== undefined
        ? await options.reconnectTurn(connection)
        : undefined;
    const started = recovery === undefined ? await connectTurn(connection) : undefined;
    const client = attached ?? started;
    if (client === undefined)
      throw new Error('The Codex runtime cannot reconnect to the saved turn.');
    const lifetime = new AbortController();
    const turnSignal = AbortSignal.any([
      input.signal,
      lifetime.signal,
      ...(input.detaching === undefined ? [] : [input.detaching]),
    ]);
    let steering: Promise<void> | undefined;
    let steeringFailure: unknown;
    let interruption: Promise<void> | undefined;
    const close = (): Promise<void> => client.close();
    const detach = (): void => {
      interruption ??= close();
    };
    input.detaching?.addEventListener('abort', detach, { once: true });
    if (input.detaching?.aborted) detach();
    try {
      turnSignal.throwIfAborted();
      let threadId: string;
      let turn: TurnPort;
      if (started !== undefined) {
        const thread =
          id === undefined
            ? await started.startThread(threadOptions, { signal: turnSignal })
            : await started.resumeThread(id, threadOptions, { signal: turnSignal });
        threadId = thread.id;
        yield { type: 'state', state: { threadId } };
        input.signal.throwIfAborted();
        const opening = thread.startTurn(
          input.message,
          { sandboxPolicy: CODEX_WORKSPACE_SANDBOX_POLICY },
          { signal: turnSignal },
        );
        // Awaited below; a failure in between is not an unhandled one.
        opening.catch(() => undefined);
        // COR-3643: recorded as the turn is sent, so a turn that is then canceled, or whose answer
        // never comes, still says who it billed.
        billing = started.billing;
        yield { type: 'call', billing: codexBillingSource(billing) };
        turn = await opening;
      } else {
        if (attached === undefined || id === undefined || typeof activeTurnId !== 'string') {
          throw new Error('The saved Codex active turn is invalid.');
        }
        threadId = id;
        const restored = await attached.resumeActiveTurn(threadId, activeTurnId, {
          signal: turnSignal,
        });
        if (restored === undefined) throw new Error('The saved Codex turn is no longer active.');
        turn = restored;
        yield { type: 'state', state: { threadId } };
      }
      activeTurn.resolve({ threadId, turn });
      const stop = () => {
        interruption ??= turn
          .interrupt({ signal: AbortSignal.timeout(2000) })
          .catch(() => undefined)
          .then(close);
      };
      input.signal.addEventListener('abort', stop, { once: true });
      if (input.signal.aborted) stop();
      steering = steer(turn, input, turnSignal).catch(async (error: unknown) => {
        if (!turnSignal.aborted) {
          steeringFailure = error;
          await close();
        }
      });
      turn.result.then(
        () => lifetime.abort(),
        () => lifetime.abort(),
      );
      let reply: string | undefined;
      try {
        for await (const notification of turn) {
          if (notification.method === 'item/agentMessage/delta') {
            yield { type: 'text-delta', delta: notification.params.delta };
          } else if (notification.method === 'item/started') {
            const activity = sessionToolStartOf(notification.params.item);
            if (activity !== undefined) yield activity;
          } else if (notification.method === 'item/completed') {
            const { item } = notification.params;
            if (reply !== undefined) {
              yield { type: 'message', text: reply };
              reply = undefined;
            }
            if (item.type === 'agentMessage') {
              if (item.phase === 'commentary') yield { type: 'message', text: item.text };
              else reply = item.text;
            } else {
              const activity = sessionToolOf(item);
              if (activity === undefined) continue;
              const decision = decisions.get(item.id);
              decisions.delete(item.id);
              yield decision === undefined
                ? activity
                : { ...activity, output: { ...activity.output, approvalDecision: decision } };
            }
          }
        }
        const result = await turn.result;
        await steering;
        if (reply !== undefined) {
          const text = reply;
          reply = undefined;
          yield {
            type: 'message',
            text,
            ...(result.status === 'completed'
              ? { forkPoint: { threadId, lastTurnId: turn.id } }
              : {}),
          };
        }
        await checkpointWrite;
        if (checkpointFailure !== undefined) throw checkpointFailure;
        if (steeringFailure !== undefined) throw steeringFailure;
        if (denialNoteFailed && !input.signal.aborted) {
          throw new Error('The approval was denied, but Codex could not receive the note.');
        }
        if (result.status === 'completed') {
          yield { type: 'state', state: { threadId, lastTurnId: turn.id } };
        } else if (!input.signal.aborted) {
          throw new Error(`Codex ended the turn with status ${result.status}.`);
        }
      } catch (error) {
        if (reply !== undefined) yield { type: 'message', text: reply };
        throw steeringFailure ?? error;
      } finally {
        input.signal.removeEventListener('abort', stop);
      }
    } finally {
      activeTurn.resolve(undefined);
      input.detaching?.removeEventListener('abort', detach);
      lifetime.abort();
      await (interruption ?? close());
      await steering;
    }
  }

  return {
    name: 'codex',
    directory,
    async fork(point) {
      const threadId = threadIdOf(point);
      const lastTurnId: unknown =
        point !== null && typeof point === 'object' && Object.hasOwn(point, 'lastTurnId')
          ? Reflect.get(point, 'lastTurnId')
          : undefined;
      if (threadId === undefined || typeof lastTurnId !== 'string' || lastTurnId === '') {
        throw new Error('The Codex reply does not have a completed turn checkpoint.');
      }
      const client = await start({ ...configuration, cwd: directory });
      try {
        const forked = await client.forkThread(threadId, { ...threadOptions, lastTurnId });
        return { threadId: forked.id };
      } finally {
        await client.close();
      }
    },
    runTurn,
    ...(options.reconnectTurn === undefined ? {} : { resumeTurn: runTurn }),
  };
}
