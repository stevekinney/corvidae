import type {
  CodexAppServerClient,
  CodexAppServerOptions,
  CodexApprovalHandlers,
  CodexThread,
  CodexTurn,
} from '@lostgradient/codex-app-server';
import type { ExternalRunner, ExternalTurnInput, JSONValue } from '@lostgradient/operative';
import { setTimeout as delay } from 'node:timers/promises';

import { sessionToolOf, sessionToolStartOf } from './codex-items.ts';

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

export interface CodexSessionRunnerOptions {
  readonly directory: string;
  readonly model: string;
  readonly instructions?: string;
  readonly approvals?: 'commands-and-file-changes' | 'commands-only';
  /** Use a persistent, host-owned Codex home so a new process can reopen the thread. */
  readonly client: Omit<CodexAppServerOptions, 'approvals' | 'cwd'> & {
    readonly codexHome: string;
  };
  readonly start: (options: CodexAppServerOptions) => Promise<
    Omit<SessionClient, 'startThread' | 'resumeThread' | 'forkThread'> & {
      startThread(...arguments_: Parameters<SessionClient['startThread']>): Promise<ThreadPort>;
      resumeThread(...arguments_: Parameters<SessionClient['resumeThread']>): Promise<ThreadPort>;
      forkThread(
        ...arguments_: Parameters<SessionClient['forkThread']>
      ): Promise<Pick<ThreadPort, 'id'>>;
    }
  >;
}

function threadIdOf(state: JSONValue | undefined): string | undefined {
  if (state === undefined) return undefined;
  if (state !== null && typeof state === 'object' && Object.hasOwn(state, 'threadId')) {
    const threadId: unknown = Reflect.get(state, 'threadId');
    if (typeof threadId === 'string' && threadId !== '') return threadId;
  }
  throw new Error('The saved Codex thread identifier is invalid.');
}

function approvalsFor(
  input: ExternalTurnInput,
  { approvals: mode, directory }: Pick<CodexSessionRunnerOptions, 'approvals' | 'directory'>,
  forwardDenial: (reason: string) => Promise<void>,
): CodexApprovalHandlers {
  async function decide(request: Parameters<ExternalTurnInput['approvals']['request']>[0]) {
    const gate = input.approvals;
    if (gate.requestDecision === undefined) {
      const outcome = await gate.request(request);
      return outcome === 'approve' ? 'accept' : outcome === 'deny' ? 'decline' : 'cancel';
    }
    const decision = await gate.requestDecision(request);
    if (decision.outcome === 'deny') {
      const reason = decision.reason?.trim();
      if (reason) await forwardDenial(reason);
      return 'decline';
    }
    return decision.outcome === 'approve' ? 'accept' : 'cancel';
  }

  return {
    async commandExecution(request, { requestId }) {
      return decide({
        protocol: 'codex',
        requestId: String(requestId),
        action: 'command',
        command: request.command ?? undefined,
        cwd: request.cwd ?? undefined,
        reason: request.reason ?? undefined,
        prompt: `Codex asks to run ${request.command ?? 'a command'}`,
        signal: input.signal,
      });
    },
    async fileChange(request, { requestId, fileChange }) {
      // Extra write access still needs an explicit decision.
      if (mode === 'commands-only' && request.grantRoot == null) return 'accept';
      return decide({
        protocol: 'codex',
        requestId: String(requestId),
        action: 'file-change',
        cwd: request.grantRoot ?? directory,
        ...fileChange,
        reason: request.reason ?? undefined,
        prompt: 'Codex asks to change files',
        signal: input.signal,
      });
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
  const { directory, model, instructions, client: configuration, start } = options;

  const threadOptions = {
    cwd: directory,
    model,
    sandbox: 'workspace-write' as const,
    approvalPolicy: 'untrusted' as const,
    ...(instructions === undefined ? {} : { developerInstructions: instructions }),
  };
  return {
    name: 'codex',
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
    async *runTurn(input) {
      const id = threadIdOf(input.state);
      input.signal.throwIfAborted();
      const activeTurn = Promise.withResolvers<TurnPort | undefined>();
      let denialNoteFailed = false;
      const client = await start({
        ...configuration,
        cwd: directory,
        approvals: approvalsFor(input, options, async (reason) => {
          try {
            const turn = await activeTurn.promise;
            if (turn === undefined || input.signal.aborted) return;
            const signal = AbortSignal.any([input.signal, AbortSignal.timeout(3_000)]);
            await turn.steer(`Approval denied. The operator’s reason: ${reason}`, { signal });
          } catch {
            // Never trade a definite denial for an error response to the approval request.
            denialNoteFailed = true;
          }
        }),
      });
      const lifetime = new AbortController();
      const turnSignal = AbortSignal.any([input.signal, lifetime.signal]);
      let steering: Promise<void> | undefined;
      let steeringFailure: unknown;
      let interruption: Promise<void> | undefined;
      const close = (): Promise<void> => client.close();
      try {
        input.signal.throwIfAborted();
        const thread =
          id === undefined
            ? await client.startThread(threadOptions, { signal: input.signal })
            : await client.resumeThread(id, threadOptions, { signal: input.signal });
        yield { type: 'state', state: { threadId: thread.id } };

        input.signal.throwIfAborted();
        const turn = await thread.startTurn(input.message, undefined, { signal: input.signal });
        activeTurn.resolve(turn);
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
                if (activity !== undefined) yield activity;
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
                ? { forkPoint: { threadId: thread.id, lastTurnId: turn.id } }
                : {}),
            };
          }
          if (steeringFailure !== undefined) throw steeringFailure;
          if (denialNoteFailed && !input.signal.aborted) {
            throw new Error('The approval was denied, but Codex could not receive the note.');
          }
          if (result.status === 'completed') {
            yield { type: 'state', state: { threadId: thread.id, lastTurnId: turn.id } };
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
        lifetime.abort();
        await (interruption ?? close());
        await steering;
      }
    },
  };
}
