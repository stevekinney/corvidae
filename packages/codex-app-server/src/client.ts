import {
  isCommandExecutionDecision,
  isFileChangeDecision,
  type CodexApprovalHandlers,
} from './approvals.ts';
import {
  JsonRpcConnection,
  type IncomingNotification,
  type IncomingRequest,
  type RequestOptions,
  type RequestOutcome,
} from './connection.ts';
import { reporter, type CodexDiagnosticHook } from './diagnostics.ts';
import { defaultChildEnvironment } from './environment-configuration.ts';
import {
  CodexBinaryNotFoundError,
  CodexClientClosedError,
  CodexProcessExitedError,
  CodexStartError,
  CodexVersionError,
} from './errors.ts';
import { isKnownNotificationMethod } from './notification-methods.ts';
import type { InitializeResponse } from './protocol/InitializeResponse.ts';
import type { ServerNotification } from './protocol/ServerNotification.ts';
import type { ThreadForkParams } from './protocol/v2/ThreadForkParams.ts';
import type { ThreadResumeParams } from './protocol/v2/ThreadResumeParams.ts';
import type { ThreadStartParams } from './protocol/v2/ThreadStartParams.ts';
import { ServerProcess } from './server-process.ts';
import { CodexThread, turnIdOf, type CodexThreadSession } from './thread.ts';
import { PINNED_CODEX_VERSION, compareVersions, versionFromUserAgent } from './version.ts';

const DEFAULT_MAX_LINE_BYTES = 8 * 1024 * 1024;
const DEFAULT_TERMINATION_GRACE_MILLISECONDS = 5_000;

export interface CodexClientInfo {
  readonly name: string;
  readonly title?: string | null;
  readonly version: string;
}

export interface CodexAppServerOptions {
  /** The Codex binary. It is looked up on the child's `PATH`, which is the caller's `environment`. */
  readonly executable?: string;
  /** Arguments placed before `app-server`, for a launcher that needs them. */
  readonly prefixArguments?: readonly string[];
  /** Arguments placed after `app-server`, such as `-c key=value` overrides. */
  readonly extraArguments?: readonly string[];
  /**
   * Exactly the child's environment. Left out, it is `PATH` and `HOME` from this process and
   * nothing else; the host's environment is never inherited wholesale.
   */
  readonly environment?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly clientInfo?: CodexClientInfo;
  /** Without a handler for a kind of approval request, that kind is declined. */
  readonly approvals?: CodexApprovalHandlers;
  readonly onDiagnostic?: CodexDiagnosticHook;
  /** The longest line the child may send, in bytes. Defaults to 8 MiB. */
  readonly maxLineBytes?: number;
  /** How long `close` waits after SIGTERM before killing the process group. Defaults to 5 seconds. */
  readonly terminationGraceMilliseconds?: number;
}

/** What `initialize` said about the server. */
export interface CodexServerIdentity extends InitializeResponse {
  /** The release parsed from `userAgent`. */
  readonly version: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A client for one `codex app-server` child process, speaking its JSON-RPC protocol over stdio.
 * `start` spawns the binary and completes the handshake; `close` ends the child.
 */
export class CodexAppServerClient {
  /** Settles when the child has ended and its streams have closed, however that came about. */
  readonly closed: Promise<void>;
  readonly #connection: JsonRpcConnection;
  readonly #process: ServerProcess;
  readonly #approvals: CodexApprovalHandlers;
  readonly #report: CodexDiagnosticHook;
  readonly #threads = new Map<string, CodexThread>();
  #closing: Promise<void> | undefined;
  #server: CodexServerIdentity | undefined;

  private constructor(
    serverProcess: ServerProcess,
    options: CodexAppServerOptions,
    report: CodexDiagnosticHook,
  ) {
    this.#process = serverProcess;
    this.#approvals = options.approvals ?? {};
    this.#report = report;
    this.#connection = new JsonRpcConnection({
      input: serverProcess.input,
      output: serverProcess.output,
      maxLineBytes: options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES,
      report,
      onNotification: (notification) => this.#route(notification),
      onServerRequest: (request) => this.#answer(request),
      onClosed: (error) => {
        this.#endThreads(error);
        void this.#shutdown();
      },
    });
    this.closed = this.#failWhenEnded(serverProcess);
  }

  /** When the child ends for any reason, whatever is still waiting on it fails with its exit status. */
  async #failWhenEnded(serverProcess: ServerProcess): Promise<void> {
    const { exitCode, signal } = await serverProcess.closed;
    this.#connection.fail(
      new CodexProcessExitedError(exitCode, signal, serverProcess.standardErrorTail),
    );
  }

  /** Starts the child, runs `initialize` and `initialized`, and checks the server's release. */
  static async start(options: CodexAppServerOptions = {}): Promise<CodexAppServerClient> {
    const report = reporter(options.onDiagnostic);
    const executable = options.executable ?? 'codex';
    let serverProcess: ServerProcess;
    try {
      serverProcess = await ServerProcess.start({
        executable,
        arguments: [
          ...(options.prefixArguments ?? []),
          'app-server',
          ...(options.extraArguments ?? []),
        ],
        environment: options.environment ?? defaultChildEnvironment(),
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        onStandardError: (text) => report({ kind: 'standard-error', text }),
        terminationGraceMilliseconds:
          options.terminationGraceMilliseconds ?? DEFAULT_TERMINATION_GRACE_MILLISECONDS,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new CodexBinaryNotFoundError(executable, PINNED_CODEX_VERSION, { cause: error });
      }
      throw new CodexStartError(`Could not start "${executable}".`, { cause: error });
    }
    const client = new CodexAppServerClient(serverProcess, options, report);
    try {
      return await client.#handshake(options.clientInfo);
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  async #handshake(clientInfo: CodexClientInfo | undefined): Promise<this> {
    const response = await this.#connection.request<InitializeResponse>('initialize', {
      clientInfo: {
        name: clientInfo?.name ?? 'lostgradient_codex_app_server',
        title: clientInfo?.title ?? null,
        version: clientInfo?.version ?? '0.0.0',
      },
      capabilities: null,
    });
    const version = versionFromUserAgent(response.userAgent);
    if (version === undefined || compareVersions(version, PINNED_CODEX_VERSION) < 0) {
      throw new CodexVersionError(PINNED_CODEX_VERSION, version, response.userAgent);
    }
    if (compareVersions(version, PINNED_CODEX_VERSION) > 0) {
      this.#report({
        kind: 'newer-server',
        requiredVersion: PINNED_CODEX_VERSION,
        actualVersion: version,
      });
    }
    this.#server = { ...response, version };
    this.#connection.notify('initialized');
    return this;
  }

  /** What `initialize` returned, and the release it names. */
  get server(): CodexServerIdentity {
    if (this.#server === undefined)
      throw new CodexStartError('The client has not finished starting.');
    return this.#server;
  }

  /** The child's process id, for a caller that supervises or inspects it. */
  get processId(): number | undefined {
    return this.#process.pid;
  }

  /** Sends any request by method name: the escape hatch for what the typed helpers do not cover. */
  request<Result>(method: string, params?: unknown, options?: RequestOptions): Promise<Result> {
    // `start` has sent the connection's one `initialize`; the server refuses a second.
    if (method === 'initialize') {
      return Promise.reject(new CodexStartError('The connection is already initialized.'));
    }
    return this.#connection.request<Result>(method, params, options);
  }

  async startThread(
    parameters: ThreadStartParams = {},
    options?: RequestOptions,
  ): Promise<CodexThread> {
    return this.#adopt(await this.request<CodexThreadSession>('thread/start', parameters, options));
  }

  async resumeThread(
    threadId: string,
    parameters: Omit<ThreadResumeParams, 'threadId'> = {},
    options?: RequestOptions,
  ): Promise<CodexThread> {
    return this.#adopt(
      await this.request<CodexThreadSession>('thread/resume', { ...parameters, threadId }, options),
    );
  }

  async forkThread(
    threadId: string,
    parameters: Omit<ThreadForkParams, 'threadId'> = {},
    options?: RequestOptions,
  ): Promise<CodexThread> {
    return this.#adopt(
      await this.request<CodexThreadSession>('thread/fork', { ...parameters, threadId }, options),
    );
  }

  /**
   * Ends the client: pending requests and open turns fail with `CodexClientClosedError` (no
   * interrupt is sent), the child's input closes, and its process group is ended.
   */
  close(): Promise<void> {
    this.#connection.fail(new CodexClientClosedError());
    return this.#shutdown();
  }

  /** The one way the child ends: whichever failure comes first starts it, and later ones share it. */
  #shutdown(): Promise<void> {
    this.#closing ??= this.#process.terminate().then(() => undefined);
    return this.#closing;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  #adopt(session: CodexThreadSession): CodexThread {
    // The response can be matched in the same read as one whose continuation closed the client;
    // a thread adopted after `#endThreads` would never be ended.
    const failure = this.#connection.failure;
    if (failure !== undefined) throw failure;
    // Rejoining a thread this client already routes returns that same object: it owns the running
    // turns, and a second owner would leave their sequences without notifications.
    const existing = this.#threads.get(session.thread.id);
    if (existing !== undefined) return existing;
    const thread = new CodexThread(this, session, this.#report);
    this.#threads.set(thread.id, thread);
    return thread;
  }

  #endThreads(error: Error): void {
    for (const thread of this.#threads.values()) thread.failTurns(error);
    this.#threads.clear();
  }

  #route(notification: IncomingNotification): void {
    const { method, params } = notification;
    // A method the pinned protocol does not define is never routed, whatever ids its parameters name.
    if (!isKnownNotificationMethod(method)) {
      this.#report({ kind: 'unhandled-notification', method });
      return;
    }
    const threadId = isRecord(params) ? params['threadId'] : undefined;
    if (typeof threadId !== 'string') {
      this.#report({ kind: 'unhandled-notification', method });
      return;
    }
    const outcome = this.#threads.get(threadId)?.route(notification as ServerNotification);
    if (outcome === undefined || outcome === 'unrouted') {
      const turnId = turnIdOf(params);
      this.#report({
        kind: 'unrouted-notification',
        method,
        ...(turnId === undefined ? {} : { turnId }),
      });
    }
  }

  async #answer(request: IncomingRequest): Promise<RequestOutcome> {
    const { method, params, id } = request;
    if (method === 'item/commandExecution/requestApproval') {
      return this.#decide(
        method,
        this.#approvals.commandExecution,
        isCommandExecutionDecision,
        params,
        id,
      );
    }
    if (method === 'item/fileChange/requestApproval') {
      return this.#decide(method, this.#approvals.fileChange, isFileChangeDecision, params, id);
    }
    this.#report({ kind: 'unsupported-server-request', method });
    return { error: { code: -32601, message: `Method not found: ${method}` } };
  }

  async #decide<Params, Decision>(
    method: string,
    handler:
      | ((params: Params, context: { requestId: string | number }) => Decision | Promise<Decision>)
      | undefined,
    isDecision: (value: unknown) => boolean,
    params: unknown,
    requestId: string | number,
  ): Promise<RequestOutcome> {
    const declined: RequestOutcome = { result: { decision: 'decline' } };
    if (handler === undefined) return declined;
    let decision: unknown;
    try {
      decision = await handler(params as Params, { requestId });
    } catch (error) {
      this.#report({
        kind: 'approval-handler-failed',
        method,
        reason: error instanceof Error ? error.message : String(error),
      });
      return declined;
    }
    if (!isDecision(decision)) {
      this.#report({ kind: 'invalid-approval-decision', method, decision });
      return declined;
    }
    return { result: { decision } };
  }
}
