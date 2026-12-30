import { resolve as resolvePath } from 'node:path';

import {
  CODEX_WORKSPACE_SANDBOX_POLICY,
  type CodexAppServerOptions,
  type CodexApprovalHandlers,
} from '@lostgradient/codex-app-server';
import {
  CHILD_EVENT_EMITTER_EXECUTION_KEY,
  ChildWorkflowAbortedEvent,
  ChildWorkflowCompletedEvent,
  ChildWorkflowFailedEvent,
  ChildWorkflowProgressEvent,
  ChildWorkflowStartedEvent,
  childBillingOf,
  isMutableChildRunRegistry,
  type BillingSource,
  type ChildApprovalGate,
  type ChildApprovalOutcome,
  type ChildApprovalRequest,
  type ChildEventEmitter,
  type RunResult,
} from '@lostgradient/operative';
import { type PeerCallJournal, type PeerCallJournalKey } from '@lostgradient/operative/a2a';
import { createTool, type ToolContext } from 'armorer';
import { Conversation } from 'conversationalist';
import { z } from 'zod';

import {
  RESULT_ITEM_LIMIT,
  progressCheckpointOf,
  progressMessageOf,
  summarizeItem,
  type CodexItemSummary,
} from './codex-items.ts';
import {
  codexBillingSource,
  type CodexClientPort,
  type CodexTurnPort,
  type StartCodexClient,
} from './codex-ports.ts';
import { startCodexAppServer } from './default-start.ts';
import {
  CodexDelegationInterruptedError,
  CodexDelegationJournalError,
  CodexDelegationMismatchError,
  CodexTurnFailedError,
} from './errors.ts';
import { fileChangeScope } from './file-change-scope.ts';

export interface CreateCodexDelegationToolOptions {
  /** The tool's name. It is also the child's agent name in the registry and in child events. */
  readonly name: string;
  /** The child’s display name when it differs from the tool name. */
  readonly childName?: string;
  /** What the tool does, for the model. */
  readonly description?: string | undefined;
  /**
   * The directories Codex may work in, by the name the model gives, each an absolute path. The host
   * names them; the model never supplies a path.
   */
  readonly directories: Readonly<Record<string, string>>;
  /** Where Codex's approval requests become reviews a person decides (`bureau.childApprovals`). */
  readonly approvals: ChildApprovalGate;
  /** Records the Codex thread a call started (`bureau.peerCalls`), so a replay finds it. */
  readonly journal: PeerCallJournal;
  /** Starts the client. Defaults to `CodexAppServerClient.start`. */
  readonly start?: StartCodexClient | undefined;
  /**
   * How long a cancel waits for a starting turn to arrive and for Codex to answer
   * `turn/interrupt` before it closes the client anyway. Defaults to five seconds.
   */
  readonly interruptWaitMilliseconds?: number | undefined;
  /** The wait itself, replaceable by a test. Defaults to a real timer. */
  readonly interruptTimer?: InterruptTimer | undefined;
  /** How each call's client starts: the binary, its environment and arguments, diagnostics. */
  readonly client?: Omit<CodexAppServerOptions, 'approvals' | 'cwd'> | undefined;
  /**
   * The clock a child's start is recorded on, in epoch milliseconds, which a chat shows how long the
   * child ran by: the one its Bureau stamps events with (`BureauOptions.displayClock`). Defaults to
   * `Date.now`.
   */
  readonly now?: (() => number) | undefined;
}

/** What the tool returns to the model when Codex finishes its turn. All of it is untrusted. */
export interface CodexDelegationResult {
  readonly untrusted: true;
  readonly threadId: string;
  readonly turnId: string;
  /** Codex's last completed message, or an empty string when it said none. */
  readonly message: string;
  /** The unique paths of completed file changes, in the order they first completed. */
  readonly changedFiles: readonly string[];
  /** The completed items, at most 200 of them. */
  readonly items: readonly CodexItemSummary[];
  /** How many completed items are not in `items`; present only when some were left out. */
  readonly truncatedItems?: number;
}

/**
 * Waits `milliseconds` and resolves, or resolves at once when `signal` aborts. A test passes its
 * own so a cancel that hangs on an unanswered interrupt does not wait in real time.
 */
export type InterruptTimer = (milliseconds: number, signal: AbortSignal) => Promise<void>;

/** How long a cancel waits for Codex to answer `turn/interrupt` before it closes the client. */
export const DEFAULT_INTERRUPT_WAIT_MILLISECONDS = 5000;

export const realInterruptTimer: InterruptTimer = (milliseconds, signal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/** What the tool returns when it started nothing. */
export interface CodexDelegationRefusal {
  readonly status: 'refused';
}

const INPUT = z.object({
  task: z.string().describe('What Codex should do.'),
  directory: z.string().describe('The name of the directory Codex works in.'),
});

const DEFAULT_DESCRIPTION =
  'Hands a task to Codex, which works in one of the named directories and returns its final message and the files it changed. A person approves what Codex asks to run or change.';

/** Directories a call is working in, by path: one Codex at a time works in one directory. */
const busyDirectories = new Set<string>();

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The `RunResult` a Codex child reports to the registry: no local conversation, steps or usage. */
function codexRunResult(
  content: string,
  finishReason: 'stop-condition' | 'aborted',
  billing: readonly BillingSource[],
): RunResult {
  return {
    conversation: new Conversation(),
    steps: [],
    content,
    parts: [],
    // Codex states no usage for a delegated run: every count is a placeholder.
    usage: { prompt: 0, completion: 0, total: 0, unstated: ['prompt', 'completion', 'total'] },
    // COR-3643: nor a price, so a turn that was sent leaves both incomplete.
    ...(billing.length === 0
      ? {}
      : { accounting: { costIncomplete: true, billing: [...billing], tokensUnstated: true } }),
    finishReason,
  };
}

function isChildEventEmitter(value: unknown): value is ChildEventEmitter {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { dispatchEvent?: unknown }).dispatchEvent === 'function'
  );
}

function abortErrorOf(reason: unknown): DOMException {
  return new DOMException(
    typeof reason === 'string' && reason !== '' ? reason : 'The Codex delegation was aborted.',
    'AbortError',
  );
}

function approvalPrompt(request: {
  readonly action: 'command' | 'file-change';
  readonly command?: string | undefined;
  readonly cwd?: string | undefined;
  readonly reason?: string | undefined;
}): string {
  const subject =
    request.action === 'command'
      ? `run ${request.command ?? 'a command'}${request.cwd === undefined ? '' : ` in ${request.cwd}`}`
      : 'change files';
  return `Codex asks to ${subject}${request.reason === undefined ? '' : `: ${request.reason}`}`;
}

/**
 * Creates a tool that hands a task to Codex in a directory the host names and returns Codex's final
 * message and changed files.
 *
 * The call is a child run. It registers in the calling run's child registry (`durable: false`, id
 * `codex-<uuid>`) and announces itself on the run's child event emitter, so aborting the call or
 * `abortChild(id)` stops Codex: `turn/interrupt` is sent, then the client is closed whatever that
 * answers, and the call throws an `AbortError`. Each approval Codex asks becomes a review through
 * `approvals`; no answer is assumed, so a turn waits for a person for as long as it takes.
 *
 * Each call runs its own Codex process, because approval handlers belong to a client, and holds its
 * directory for the call's length: a second call into a directory that is in use returns
 * `{ status: 'refused' }`. Codex works under `workspace-write` and `approvalPolicy: 'untrusted'`.
 *
 * With a run and an operation key, the call records its thread in `journal` before it starts the
 * turn. A replay of that call after a restart finds the record, starts no process, and throws
 * {@link CodexDelegationInterruptedError}: it never resumes the thread and never sends the task
 * again, since the first attempt may have changed files.
 */
export function createCodexDelegationTool(options: CreateCodexDelegationToolOptions) {
  const { name, directories, approvals, journal } = options;
  const start: StartCodexClient = options.start ?? startCodexAppServer;
  const interruptWait = options.interruptWaitMilliseconds ?? DEFAULT_INTERRUPT_WAIT_MILLISECONDS;
  const interruptTimer = options.interruptTimer ?? realInterruptTimer;
  const description = options.description ?? DEFAULT_DESCRIPTION;
  const directoryNames = Object.keys(directories);

  return createTool({
    name,
    description: `${description} Directories: ${directoryNames.join(', ')}.`,
    input: INPUT,
    execute: async (
      params: z.infer<typeof INPUT>,
      context: ToolContext,
    ): Promise<CodexDelegationResult | CodexDelegationRefusal> => {
      if (!Object.hasOwn(directories, params.directory)) return { status: 'refused' };
      const directory = resolvePath(directories[params.directory] as string);

      const executionRegistry = context.executionContext?.['childRegistry'];
      const registry = isMutableChildRunRegistry(executionRegistry) ? executionRegistry : undefined;
      const executionEmitter = context.executionContext?.[CHILD_EVENT_EMITTER_EXECUTION_KEY];
      // Absent for a call resumed after its approval, which is no longer inside the run's step.
      const emitter = isChildEventEmitter(executionEmitter) ? executionEmitter : undefined;
      const executionParentRunId = context.executionContext?.['parentRunId'];
      const parentRunId = typeof executionParentRunId === 'string' ? executionParentRunId : '';

      // A call that cannot be keyed is not journaled: it has nothing a replay could find.
      const operationKey = context.durableOperationKey;
      const journalKey: PeerCallJournalKey | undefined =
        operationKey !== undefined && parentRunId !== ''
          ? { parentRunId, operationKey }
          : undefined;
      const requestDigest =
        journalKey === undefined
          ? ''
          : await sha256Hex(JSON.stringify([name, directory, params.task]));
      // A failed read stops the call before anything starts: starting again could repeat its work.
      const recorded = journalKey === undefined ? undefined : await journal.read(journalKey);
      if (recorded !== undefined && recorded.requestDigest !== requestDigest) {
        throw new CodexDelegationMismatchError(recorded.taskId);
      }
      // Checked and taken in one step, with no await between them, so two calls cannot both take
      // it. A replay runs nothing, so it holds nothing.
      const holdsDirectory = recorded === undefined;
      if (holdsDirectory) {
        if (busyDirectories.has(directory)) return { status: 'refused' };
        busyDirectories.add(directory);
      }

      const childRunId = `codex-${crypto.randomUUID()}`;
      const startedAt = (options.now ?? Date.now)();
      const controller = new AbortController();
      const signal =
        context.signal === undefined
          ? controller.signal
          : AbortSignal.any([context.signal, controller.signal]);
      // A run's execution context names the run and not its agent, so the parent's agent name is
      // left empty, as `dispatchChildRun` leaves it when it is not told.
      const childAgentName = options.childName ?? name;
      const correlation = { parentAgentName: '', parentRunId, childAgentName, childRunId };
      // COR-3643: who the call's turn bills, once it was sent, told to the host of the parent run.
      const childBilling = childBillingOf(context.executionContext);
      // A replay's first attempt may have sent its turn, and the journal does not say who it billed.
      let billing: readonly BillingSource[] = recorded === undefined ? [] : ['unknown'];
      let finished = false;
      let announced = false;
      const announce = (
        status: 'completed' | 'failed' | 'aborted',
        reason: string | undefined,
      ): void => {
        if (announced) return;
        announced = true;
        emitter?.dispatchEvent(
          status === 'completed'
            ? new ChildWorkflowCompletedEvent(correlation)
            : status === 'aborted'
              ? new ChildWorkflowAbortedEvent({ ...correlation, reason })
              : new ChildWorkflowFailedEvent({ ...correlation, reason: reason ?? 'failed' }),
        );
      };
      const finish = (
        status: 'completed' | 'failed' | 'aborted',
        reason: string | undefined,
        result?: RunResult,
      ): void => {
        if (finished) return;
        finished = true;
        childBilling?.settled(parentRunId, childRunId, billing);
        registry?.settle(childRunId, status, result);
        announce(status, reason);
      };
      // Keep the outcome listener through cleanup so the parent still hears the settlement if it
      // is canceled while the client is closing. The registry settles separately after cleanup.
      const announceAbort = () =>
        announce('aborted', typeof signal.reason === 'string' ? signal.reason : undefined);

      try {
        registry?.register({
          id: childRunId,
          parentId: parentRunId,
          agentName: childAgentName,
          durable: false,
          abort: (reason) => controller.abort(reason),
        });
        childBilling?.started(parentRunId, childRunId);
        emitter?.dispatchEvent(
          new ChildWorkflowStartedEvent({
            ...correlation,
            toolCallId: context.toolCall?.id,
            input: params.task,
            durable: false,
          }),
        );

        // A replay finds the thread its first attempt started: that process is gone, and Codex is
        // not resumed or sent the task again.
        if (recorded !== undefined) throw new CodexDelegationInterruptedError(recorded.taskId);
        signal.addEventListener('abort', announceAbort, { once: true });
        return await delegate();
      } catch (error) {
        const aborted = signal.aborted;
        const thrown = aborted ? abortErrorOf(signal.reason) : error;
        if (aborted) {
          finish(
            'aborted',
            typeof signal.reason === 'string' ? signal.reason : undefined,
            codexRunResult('', 'aborted', billing),
          );
        } else {
          finish('failed', error instanceof Error ? error.message : String(error));
        }
        throw thrown;
      } finally {
        signal.removeEventListener('abort', announceAbort);
        if (holdsDirectory) busyDirectories.delete(directory);
      }

      /** One call's run of Codex: the client, the thread, the turn and the approvals it asks. */
      async function delegate(): Promise<CodexDelegationResult> {
        // Aborting this closes every review of the call that is still open.
        const reviews = new AbortController();
        const asked = new Set<Promise<unknown>>();
        const ask = (
          request: Omit<
            ChildApprovalRequest,
            'parentRunId' | 'childRunId' | 'protocol' | 'prompt' | 'signal'
          >,
        ): Promise<ChildApprovalOutcome> => {
          const outcome = approvals.request({
            ...request,
            parentRunId,
            childRunId,
            protocol: 'codex',
            prompt: approvalPrompt(request),
            signal: reviews.signal,
          });
          asked.add(outcome);
          return outcome;
        };
        const decisionOf = (outcome: ChildApprovalOutcome): 'accept' | 'decline' | 'cancel' =>
          outcome === 'approve' ? 'accept' : outcome === 'deny' ? 'decline' : 'cancel';
        const handlers: CodexApprovalHandlers = {
          commandExecution: async (request, { requestId }) =>
            decisionOf(
              await ask({
                requestId: String(requestId),
                action: 'command',
                command: request.command ?? undefined,
                cwd: request.cwd ?? undefined,
                reason: request.reason ?? undefined,
              }),
            ),
          fileChange: async (request, { requestId, fileChange }) => {
            const scope =
              request.grantRoot == null ? await fileChangeScope(directory, fileChange) : 'unknown';
            return decisionOf(
              await ask({
                requestId: String(requestId),
                action: 'file-change',
                cwd: request.grantRoot ?? directory,
                changes: fileChange?.changes,
                fileCount: fileChange?.fileCount,
                insideFolder: scope === 'unknown' ? undefined : true,
                reason: request.reason ?? undefined,
              }),
            );
          },
        };

        let client: CodexClientPort | undefined;
        // Set as soon as the turn is asked for: Codex can have it, and be asking a person about it,
        // before the host hands it back.
        let starting: Promise<CodexTurnPort> | undefined;
        let stopping: Promise<void> | undefined;
        let closing: Promise<void> | undefined;
        // Closes the client once, whoever asks first. Nothing to close until a client has started.
        const closeClient = (deadline?: Promise<void>): Promise<void> => {
          if (client === undefined) return Promise.resolve();
          closing ??= client
            .close(deadline === undefined ? undefined : { deadline })
            .catch(() => undefined);
          return closing;
        };
        // The turn is asked to stop and then the client is closed, whatever the stop answers.
        const stop = (): void => {
          stopping ??= (async () => {
            // One wait for the whole cancel, from now: the interrupt, which a turn that starts late
            // still gets, and then the close. The close below ends the turn whether Codex took the
            // interrupt, refused it, or never answered; the client has no request timeout.
            const waiting = new AbortController();
            const deadline = interruptTimer(interruptWait, waiting.signal);
            try {
              if (starting !== undefined) {
                await Promise.race([
                  starting.then((turn) => turn.interrupt()).catch(() => undefined),
                  deadline,
                ]);
              }
              await closeClient(deadline);
            } finally {
              waiting.abort();
            }
          })();
        };
        signal.addEventListener('abort', stop, { once: true });
        try {
          // A call that is already cancelled starts no process.
          signal.throwIfAborted();
          client = await start({ ...options.client, cwd: directory, approvals: handlers });
          signal.throwIfAborted();
          if (client.billing !== undefined) {
            emitter?.dispatchEvent(
              new ChildWorkflowProgressEvent({
                parentRunId,
                childRunId,
                progress: { checkpoint: { billing: client.billing, startedAt } },
              }),
            );
          }
          const thread = await client.startThread({
            cwd: directory,
            approvalPolicy: 'untrusted',
          });
          signal.throwIfAborted();
          if (journalKey !== undefined) {
            try {
              await journal.write(journalKey, {
                taskId: thread.id,
                contextId: '',
                requestDigest,
              });
            } catch (error) {
              throw new CodexDelegationJournalError(thread.id, error);
            }
          }
          signal.throwIfAborted();
          billing = [codexBillingSource(client.billing)];
          starting = thread.startTurn(params.task, {
            sandboxPolicy: CODEX_WORKSPACE_SANDBOX_POLICY,
          });
          const turn = await starting;

          let message = '';
          const changedFiles = new Set<string>();
          const items: CodexItemSummary[] = [];
          let truncatedItems = 0;
          for await (const event of turn) {
            if (event.method === 'item/started') {
              const { item } = event.params;
              if (options.childName !== undefined && item.type === 'commandExecution') {
                emitter?.dispatchEvent(
                  new ChildWorkflowProgressEvent({
                    parentRunId,
                    childRunId,
                    progress: {
                      message: `Running ${item.command.slice(0, 490)}…`,
                      checkpoint: progressCheckpointOf(item, true),
                    },
                  }),
                );
              }
            }
            if (event.method !== 'item/completed') continue;
            const { item } = event.params;
            const progress = progressMessageOf(item);
            context.progress({ message: progress });
            if (
              options.childName !== undefined &&
              (item.type === 'commandExecution' ||
                item.type === 'fileChange' ||
                item.type === 'agentMessage')
            ) {
              emitter?.dispatchEvent(
                new ChildWorkflowProgressEvent({
                  parentRunId,
                  childRunId,
                  progress: { message: progress, checkpoint: progressCheckpointOf(item) },
                }),
              );
            }
            if (items.length < RESULT_ITEM_LIMIT) items.push(summarizeItem(item));
            else truncatedItems += 1;
            if (item.type === 'agentMessage') message = item.text;
            // A change Codex was declined or failed to make is not a changed file.
            if (item.type === 'fileChange' && item.status === 'completed') {
              for (const change of item.changes) changedFiles.add(change.path);
            }
          }
          const result = await turn.result;
          if (signal.aborted) throw abortErrorOf(signal.reason);
          if (result.status !== 'completed') {
            throw new CodexTurnFailedError(result.status, result.turn.error?.message);
          }
          finish('completed', undefined, codexRunResult(message, 'stop-condition', billing));
          return {
            untrusted: true,
            threadId: thread.id,
            turnId: turn.id,
            message,
            changedFiles: [...changedFiles],
            items,
            ...(truncatedItems === 0 ? {} : { truncatedItems }),
          };
        } finally {
          signal.removeEventListener('abort', stop);
          // The turn is over, so no review of it can still be answered: each one closes, and the
          // call waits for the closings to be recorded before it returns.
          reviews.abort();
          await Promise.allSettled(asked);
          // A call that was aborted has already started its stop, which closes the client unless
          // the abort came before the client had started: this closes whatever is left open.
          await stopping;
          await closeClient();
        }
      }
    },
  });
}
