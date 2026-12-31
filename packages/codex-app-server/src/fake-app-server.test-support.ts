import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

import { LineSplitter } from './line-splitter.ts';
import { fakeSwitches, reportedEnvironment } from './test-environment-configuration.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

export interface FakeAppServerOptions {
  /** The release the fake reports in `userAgent`. */
  readonly version?: string;
  /** Keeps a pending request when a new test socket initializes. */
  readonly reconnectable?: boolean;
  /** Holds an in-progress command until the browser fixture releases it. */
  readonly waitForCommand?: () => Promise<void>;
  /** Called with each method the fake receives, in order. */
  readonly onReceived?: (method: string) => void;
  /**
   * Awaited before each request is answered, so a test can hold a turn start open with a promise
   * of its own.
   */
  readonly before?: (method: string) => Promise<void> | undefined;
  /** Awaited before a turn told to be rejected or to fail ends, so a test can act first. */
  readonly beforeFailure?: () => Promise<void> | undefined;
  /** Called with the decision each approval was answered with. */
  readonly onApprovalAnswer?: (decision: string) => void;
  /** What a turn told to `exit` does instead of ending this process, for an in-process fake. */
  readonly onExit?: () => void;
  /** Methods that are received and logged but never answered. */
  readonly unanswered?: readonly string[];
  /**
   * The child's `CODEX_HOME`. When set, the fake keeps a marker per started thread and a rollout per
   * thread that ran a turn there, and `thread/resume` fails for a thread without a rollout, as
   * Codex does.
   */
  readonly home?: string;
  /**
   * The credential the client supplied. `account/read` then answers as Codex does for an
   * environment credential. A credential containing `fail-handshake` makes `initialize` fail, one
   * containing `hang-handshake` leaves it unanswered, and one containing `expired` makes every turn
   * fail with a 401, as a rejected token does.
   */
  readonly credential?: string;
}

type Message = Record<string, unknown>;

/** What `approve-files` asks about: a changed file, a long move, and a move that changes no line. */
const SEVERAL_CHANGES: readonly Message[] = [
  {
    path: 'notes.txt',
    kind: { type: 'update', move_path: null },
    diff: '@@ -1 +1 @@\n-old\n+new',
  },
  {
    // Names without a place to break a line.
    path: 'packages/documentation/introduction_to_the_whole_application.md',
    kind: {
      type: 'update',
      move_path: 'archive/documentation/introduction_to_the_whole_application.md',
    },
    diff: '@@ -1 +1 @@\n-one\n+two',
  },
  { path: 'draft.md', kind: { type: 'update', move_path: 'final.md' }, diff: '' },
];

interface ActiveTurn {
  readonly threadId: string;
  readonly turnId: string;
  readonly steered: string[];
  readonly approvalItemId: string;
}

/**
 * A scripted stand-in for `codex app-server`. The first text of a `turn/start` picks what the turn
 * does: `batched` holds the response until the next `fake/emit` and sends it in that reply's write,
 * `hold` runs until it is steered or interrupted, `early` sends an event before the response,
 * `approve-command`, `approve-file` and `approve-files` ask the client for an approval and report the
 * decision as the agent message, and anything else completes at once with the message "ready". The `fake/`
 * methods report the environment and arguments, write to standard error, end the process, or never
 * answer.
 */
export class FakeAppServer {
  /** Every request and notification received, in order. */
  readonly received: Message[] = [];
  readonly #output: Writable;
  readonly #options: FakeAppServerOptions;
  readonly #answers = new Map<number, (message: Message) => void>();
  readonly #pendingRequests = new Map<number, Message>();
  #initializeCount = 0;
  #nextThread = 1;
  #nextTurn = 1;
  #nextServerRequest = 1000;
  /** The running turn of each thread: as in Codex, a turn on one thread leaves the others running. */
  readonly #active = new Map<string, ActiveTurn>();
  readonly #folders = new Map<string, string>();
  #held: Message[] = [];

  constructor(input: Readable, output: Writable, options: FakeAppServerOptions = {}) {
    this.#output = output;
    this.#options = options;
    if (options.home !== undefined) {
      mkdirSync(join(options.home, 'threads'), { recursive: true });
      mkdirSync(join(options.home, 'rollouts'), { recursive: true });
      // A restarted child goes on from the threads the earlier one started.
      this.#nextThread = readdirSync(join(options.home, 'threads')).length + 1;
    }
    const splitter = new LineSplitter(8 * 1024 * 1024);
    input.on('data', (chunk: Uint8Array) => {
      for (const line of splitter.push(chunk)) this.#handle(JSON.parse(line) as Message);
    });
  }

  get initializeCount(): number {
    return this.#initializeCount;
  }

  send(message: Message): void {
    this.#output.write(`${JSON.stringify(message)}\n`);
  }

  #handle(message: Message): void {
    const method = message['method'];
    const id = message['id'];
    if (typeof method !== 'string') {
      const answer = typeof id === 'number' ? this.#answers.get(id) : undefined;
      if (answer !== undefined) answer(message);
      return;
    }
    this.received.push(message);
    this.#options.onReceived?.(method);
    if (typeof id === 'number')
      void this.#request(id, method, (message['params'] ?? {}) as Message);
  }

  #reply(id: number, result: unknown): void {
    this.send({ id, result });
  }

  /** Keeps the folder a client names for a thread, which is where its commands run. */
  #workIn(threadId: string, { cwd }: Message): void {
    if (typeof cwd === 'string') this.#folders.set(threadId, cwd);
  }

  #folderOf(threadId: string): string {
    return this.#folders.get(threadId) ?? this.#options.home ?? process.cwd();
  }

  #marker(kind: 'threads' | 'rollouts', threadId: string): void {
    const { home } = this.#options;
    if (home !== undefined) writeFileSync(join(home, kind, threadId), '');
  }

  #hasRollout(threadId: string): boolean {
    const { home } = this.#options;
    return home === undefined || existsSync(join(home, 'rollouts', threadId));
  }

  async #request(id: number, method: string, params: Message): Promise<void> {
    if (this.#options.unanswered?.includes(method) === true) return;
    await this.#options.before?.(method);
    switch (method) {
      case 'initialize': {
        if (this.#options.credential?.includes('hang-handshake') === true) return;
        if (this.#options.credential?.includes('fail-handshake') === true) {
          this.send({
            id,
            error: { code: -32600, message: `Refused ${this.#options.credential}` },
          });
          return;
        }
        this.#initializeCount += 1;
        if (this.#initializeCount > 1 && this.#options.reconnectable !== true) {
          this.send({ id, error: { code: -32600, message: 'Already initialized' } });
          return;
        }
        const client = params['clientInfo'] as { name: string };
        this.#reply(id, {
          userAgent: `${client.name}/${this.#options.version ?? PINNED_CODEX_VERSION} (Fake OS 1.0; arm64) fake (fake; 0)`,
          codexHome: '/fake/codex-home',
          platformFamily: 'unix',
          platformOs: 'macos',
        });
        return;
      }
      case 'model/list':
        this.#reply(id, {
          data: [{ id: 'gpt-5', model: 'gpt-5', displayName: 'GPT-5', hidden: false }],
          nextCursor: null,
        });
        return;
      case 'thread/start': {
        const threadId = `thread-${this.#nextThread++}`;
        this.#marker('threads', threadId);
        this.#workIn(threadId, params);
        this.#reply(id, this.#session(threadId, null));
        return;
      }
      case 'thread/resume':
        if (!this.#hasRollout(String(params['threadId']))) {
          this.send({
            id,
            error: {
              code: -32600,
              message: `no rollout found for thread id ${String(params['threadId'])}`,
            },
          });
          return;
        }
        this.#workIn(String(params['threadId']), params);
        this.#reply(id, this.#session(String(params['threadId']), null));
        if (this.#options.reconnectable === true && params['excludeTurns'] === false) {
          for (const request of this.#pendingRequests.values()) this.send(request);
        }
        return;
      case 'account/read':
        // With a credential in the environment, Codex reports no account and wants no login.
        this.#reply(id, {
          account: null,
          userId: null,
          requiresOpenaiAuth: this.#options.credential === undefined,
        });
        return;
      case 'account/rateLimits/read':
        this.send({
          id,
          error: {
            code: -32600,
            message: 'codex account authentication required to read rate limits',
          },
        });
        return;
      case 'fake/arguments':
        this.#reply(id, { arguments: process.argv.slice(2) });
        return;
      case 'fake/stderr':
        process.stderr.write(String(params['text']));
        this.#reply(id, {});
        return;
      case 'thread/fork':
        this.#reply(
          id,
          this.#session(`fork-of-${String(params['threadId'])}`, String(params['threadId'])),
        );
        return;
      case 'turn/start':
        await this.#startTurn(id, params);
        return;
      case 'turn/steer':
        this.#steer(id, params);
        return;
      case 'turn/interrupt':
        this.#interrupt(id, params);
        return;
      case 'fake/environment':
        this.#reply(id, { environment: reportedEnvironment() });
        return;
      case 'fake/exit':
        process.exit(3);
      case 'fake/never':
        return;
      case 'fake/spawn-descendant':
        // Inherits the fake's process group, as a command Codex runs would.
        // The shell waits on `sleep` and carries the marker as its `$0`, so the process table shows it.
        // With `ignoreTerm` it ignores SIGTERM, as a command with its own handler would.
        if (params['ignoreTerm'] === true) {
          // The reply waits for the shell to say the trap is installed, so SIGTERM cannot beat it.
          const stubborn = spawnWithHangGuard(
            [
              '/bin/sh',
              '-c',
              'trap "" TERM; echo ready; sleep 300; : "$0"',
              String(params['marker']),
            ],
            { stdout: 'pipe', stderr: 'ignore' },
          );
          for await (const chunk of stubborn.stdout) {
            void chunk;
            break;
          }
          this.#reply(id, {});
          return;
        }
        spawnWithHangGuard(['/bin/sh', '-c', 'sleep 300; : "$0"', String(params['marker'])], {
          stdout: 'ignore',
          stderr: 'ignore',
        });
        this.#reply(id, {});
        return;
      case 'fake/emit': {
        for (const message of params['messages'] as Message[]) this.send(message);
        // A `batched` turn's response leaves in the same write as this reply, so the client reads
        // both in one chunk: the first continuation runs after the second response is matched.
        const lines = [{ id, result: {} }, ...this.#held];
        this.#held = [];
        this.#output.write(lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
        return;
      }
      case 'fake/flood':
        this.#reply(id, { filler: 'x'.repeat(Number(params['length'])) });
        return;
      default:
        this.send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  }

  #session(threadId: string, forkedFromId: string | null): Message {
    const running = this.#active.get(threadId);
    return {
      thread: {
        id: threadId,
        forkedFromId,
        preview: '',
        cwd: '/fake',
        cliVersion: 'fake',
        turns: running === undefined ? [] : [this.#turn(running.turnId, 'inProgress')],
      },
      model: 'fake-model',
      modelProvider: 'fake',
      cwd: '/fake',
      approvalPolicy: 'never',
      sandbox: { type: 'readOnly' },
    };
  }

  #turn(turnId: string, status: string, error: Message | null = null): Message {
    return { id: turnId, items: [], status, error };
  }

  /** What Codex reports for a token the API refuses: the 401 inside an HTTP connection failure. */
  #unauthorized(): Message {
    return {
      message: 'unexpected status 401 Unauthorized',
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
      additionalDetails: null,
      misalignment: null,
    };
  }

  /** How a turn told to fail ends: an ordinary error, or a quota the account is over. */
  #failTurn(turn: ActiveTurn, rateLimited: boolean): void {
    this.#active.delete(turn.threadId);
    this.#notify('turn/completed', {
      threadId: turn.threadId,
      turn: this.#turn(turn.turnId, 'failed', {
        message: rateLimited ? 'exceeded retry limit, last status: 429' : 'the model stream failed',
        codexErrorInfo: rateLimited
          ? { responseTooManyFailedAttempts: { httpStatusCode: 429 } }
          : 'other',
        additionalDetails: null,
        misalignment: null,
      }),
    });
  }

  #notify(method: string, params: Message): void {
    this.send({ method, params });
  }

  #agentMessage(turn: ActiveTurn, itemId: string, text: string): void {
    const item = { type: 'agentMessage', id: itemId, text };
    this.#notify('item/started', {
      threadId: turn.threadId,
      turnId: turn.turnId,
      item: { ...item, text: '' },
    });
    this.#notify('item/agentMessage/delta', {
      threadId: turn.threadId,
      turnId: turn.turnId,
      itemId,
      delta: text,
    });
    this.#notify('item/completed', { threadId: turn.threadId, turnId: turn.turnId, item });
  }

  #complete(turn: ActiveTurn, status: string): void {
    this.#active.delete(turn.threadId);
    this.#notify('turn/completed', {
      threadId: turn.threadId,
      turn: this.#turn(turn.turnId, status),
    });
  }

  async #startTurn(id: number, params: Message): Promise<void> {
    const threadId = String(params['threadId']);
    const turn: ActiveTurn = {
      threadId,
      turnId: `turn-${this.#nextTurn++}`,
      steered: [],
      approvalItemId: crypto.randomUUID(),
    };
    const input = params['input'] as { text?: string }[];
    const text = input[0]?.text ?? '';
    if (text === 'early') {
      this.#notify('item/started', {
        threadId,
        turnId: turn.turnId,
        item: { type: 'agentMessage', id: 'early-item', text: '' },
      });
    }
    this.#active.set(threadId, turn);
    this.#marker('rollouts', threadId);
    const response = { id, result: { turn: this.#turn(turn.turnId, 'inProgress') } };
    if (text === 'batched') this.#held.push(response);
    else this.send(response);
    this.#notify('turn/started', { threadId, turn: this.#turn(turn.turnId, 'inProgress') });
    if (text === 'unauthorized' || text === 'fail') {
      const held = this.#options.beforeFailure?.();
      if (held !== undefined) {
        // A held turn says so: the client that reads this has its turn.
        this.#agentMessage(turn, 'held-item', 'held');
        await held;
      }
    }
    if (this.#options.credential?.includes('expired') === true || text === 'unauthorized') {
      this.#notify('error', {
        error: this.#unauthorized(),
        willRetry: false,
        threadId,
        turnId: turn.turnId,
      });
      this.#active.delete(threadId);
      this.#notify('turn/completed', {
        threadId,
        turn: this.#turn(turn.turnId, 'failed', this.#unauthorized()),
      });
      return;
    }
    if (text === 'hold') return;
    if (text === 'fail' || text === 'rate-limit')
      return this.#failTurn(turn, text === 'rate-limit');
    if (text === 'interrupted-elsewhere') return this.#complete(turn, 'interrupted');
    if (text === 'exit') return (this.#options.onExit ?? (() => process.exit(3)))();
    const wideOutput = text === 'run-command-wide';
    if (text === 'run-command-slow' || text === 'fail-command' || wideOutput) {
      const failed = text === 'fail-command';
      const longLine = 'workspace-file-description '.repeat(7).trimEnd();
      const item = {
        id: crypto.randomUUID(),
        type: 'commandExecution',
        command: failed ? 'missing-command' : 'printf ready',
        cwd: this.#folderOf(threadId),
        commandActions: [],
        status: 'inProgress',
        exitCode: null,
        durationMs: null,
        aggregatedOutput: null,
      };
      this.#notify('item/started', { threadId, turnId: turn.turnId, item });
      if (!failed) await (this.#options.waitForCommand?.() ?? delay(3_000));
      if (this.#active.get(threadId) !== turn) return;
      this.#notify('item/completed', {
        threadId,
        turnId: turn.turnId,
        item: {
          ...item,
          status: failed ? 'failed' : 'completed',
          exitCode: failed ? null : 0,
          durationMs: failed ? null : 3_000,
          aggregatedOutput: failed
            ? 'Executable not found'
            : wideOutput
              ? Array.from({ length: 30 }, (_, index) => `${index + 1}: ${longLine}`).join('\n')
              : 'Fixture command output',
        },
      });
      if (wideOutput) {
        this.#notify('item/completed', {
          threadId,
          turnId: turn.turnId,
          item: {
            id: crypto.randomUUID(),
            type: 'fileChange',
            status: 'completed',
            changes: [
              {
                path: 'wide-notes.txt',
                kind: { type: 'update', move_path: null },
                diff: `@@ -1 +1 @@\n-old ${longLine}\n+new ${longLine}`,
              },
            ],
          },
        });
      }
      this.#agentMessage(
        turn,
        'command-answer',
        failed ? 'The command failed.' : 'The command finished.',
      );
    } else if (text === 'approve-command' || text === 'approve-file' || text === 'approve-files') {
      const decision = await this.#askApproval(
        turn,
        text === 'approve-command',
        text === 'approve-files' ? SEVERAL_CHANGES : undefined,
      );
      if (text === 'approve-command') {
        const outcome: unknown =
          typeof decision === 'object' && decision !== null
            ? Reflect.get(decision, 'decision')
            : undefined;
        const approved = outcome === 'accept' || outcome === 'acceptForSession';
        this.#notify('item/completed', {
          threadId,
          turnId: turn.turnId,
          item: {
            id: turn.approvalItemId,
            type: 'commandExecution',
            command: 'rm -rf build',
            cwd: this.#folderOf(threadId),
            commandActions: [],
            status: approved ? 'completed' : 'declined',
            exitCode: approved ? 0 : null,
            durationMs: approved ? 25 : null,
            aggregatedOutput: null,
          },
        });
      }
      for (const [index, message] of turn.steered.entries()) {
        this.#agentMessage(turn, `steer-item-${index}`, `steered:${message}`);
      }
      this.#agentMessage(turn, 'approval-item', JSON.stringify(decision));
    } else {
      this.#agentMessage(turn, 'message-item', 'ready');
    }
    this.#complete(turn, 'completed');
  }

  #askApproval(
    turn: ActiveTurn,
    command: boolean,
    changes: readonly Message[] = [
      {
        path: 'notes.txt',
        kind: { type: 'update', move_path: null },
        diff: '@@ -1 +1 @@\n-old\n+new',
      },
    ],
  ): Promise<unknown> {
    const requestId = this.#nextServerRequest++;
    return new Promise((resolve) => {
      this.#answers.set(requestId, (response) => {
        this.#answers.delete(requestId);
        this.#pendingRequests.delete(requestId);
        this.#notify('serverRequest/resolved', { threadId: turn.threadId, requestId });
        const result = response['result'] as Message | undefined;
        this.#options.onApprovalAnswer?.(String(result?.['decision']));
        resolve(response['result'] ?? response['error']);
      });
      const common = {
        threadId: turn.threadId,
        turnId: turn.turnId,
        itemId: turn.approvalItemId,
        startedAtMs: 0,
      };
      if (!command) {
        // Codex sends updates while the model writes the patch, and then the item itself.
        this.#notify('item/fileChange/patchUpdated', {
          ...common,
          changes: [
            {
              path: 'notes.txt',
              kind: { type: 'update', move_path: null },
              diff: '@@ -1 +1 @@\n-old\n+draft',
            },
          ],
        });
        this.#notify('item/started', {
          ...common,
          item: {
            id: common.itemId,
            type: 'fileChange',
            changes,
            status: 'inProgress',
          },
        });
      }
      const request = command
        ? {
            id: requestId,
            method: 'item/commandExecution/requestApproval',
            params: {
              ...common,
              kind: 'command',
              environmentId: null,
              command: 'rm -rf build',
              cwd: this.#folderOf(turn.threadId),
              reason: 'Clear the generated build before rebuilding.',
              proposedExecpolicyAmendment: ['rm', '-rf', 'build'],
            },
          }
        : {
            id: requestId,
            method: 'item/fileChange/requestApproval',
            params: { ...common, reason: 'write outside the workspace' },
          };
      this.#pendingRequests.set(requestId, request);
      this.send(request);
    });
  }

  #steer(id: number, params: Message): void {
    const turn = this.#active.get(String(params['threadId']));
    if (turn === undefined || turn.turnId !== params['expectedTurnId']) {
      this.send({ id, error: { code: -32600, message: 'No matching active turn' } });
      return;
    }
    const input = params['input'] as { text?: string }[];
    this.#reply(id, { turnId: turn.turnId });
    const text = input[0]?.text ?? '';
    if (this.#answers.size > 0) {
      turn.steered.push(text);
      return;
    }
    this.#agentMessage(turn, 'steer-item', `steered:${text}`);
    this.#complete(turn, 'completed');
  }

  #interrupt(id: number, params: Message): void {
    const turn = this.#active.get(String(params['threadId']));
    this.#reply(id, {});
    if (turn !== undefined && turn.turnId === params['turnId']) this.#complete(turn, 'interrupted');
  }
}

if (import.meta.main) {
  const { logPath, version, unanswered, home, credential } = fakeSwitches();
  const fake = new FakeAppServer(process.stdin, process.stdout, {
    ...(version === undefined ? {} : { version }),
    unanswered,
    ...(home === undefined ? {} : { home }),
    ...(credential === undefined ? {} : { credential }),
    onReceived: (method) => {
      if (logPath !== undefined) appendFileSync(logPath, `${method}\n`);
    },
    onApprovalAnswer: (decision) => {
      if (logPath !== undefined) appendFileSync(logPath, `approval-answer:${decision}\n`);
    },
  });
  void fake;
  // The real server ends when its input closes; so does the fake.
  process.stdin.on('end', () => process.exit(0));
}
