import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelListResponse } from './protocol/v2/ModelListResponse.ts';

import {
  isCommandExecutionDecision,
  isFileChangeDecision,
  pendingFileChanges,
  type ApprovalContext,
  type CodexApprovalHandlers,
} from './approvals.ts';
import {
  DEFAULT_REQUEST_TIMEOUT_MILLISECONDS,
  JsonRpcConnection,
  realTimers,
  type CodexTimers,
  type IncomingNotification,
  type IncomingRequest,
  type RequestOptions,
  type RequestOutcome,
} from './connection.ts';
import {
  Redactor,
  Shield,
  assertCredentialOptions,
  assertTimeout,
  credentialArguments,
  credentialVariable,
  readToken,
  type CodexCredential,
} from './credential.ts';
import { reporter, type CodexDiagnosticHook } from './diagnostics.ts';
import { defaultChildEnvironment } from './environment-configuration.ts';
import {
  CodexBinaryNotFoundError,
  CodexClientClosedError,
  CodexCredentialError,
  CodexProcessExitedError,
  CodexRequestTimeoutError,
  CodexRestartedError,
  CodexStartError,
  CodexVersionError,
} from './errors.ts';
import { isKnownNotificationMethod } from './notification-methods.ts';
import type { InitializeResponse } from './protocol/InitializeResponse.ts';
import type { ServerNotification } from './protocol/ServerNotification.ts';
import type { GetAccountRateLimitsResponse } from './protocol/v2/GetAccountRateLimitsResponse.ts';
import type { GetAccountResponse } from './protocol/v2/GetAccountResponse.ts';
import { ServerProcess } from './server-process.ts';
import {
  assertThreadArguments,
  checkedParameters,
  type ThreadForkParams,
  type ThreadResumeParams,
  type ThreadStartParams,
} from './thread-options.ts';
import { CodexThread, turnIdOf, type CodexThreadSession } from './thread.ts';
import type { CodexTurn } from './turn.ts';
import { connectUnixServer, type ServerTransport } from './unix-server-transport.ts';
import { PINNED_CODEX_VERSION, compareVersions, versionFromUserAgent } from './version.ts';

const DEFAULT_MAX_LINE_BYTES = 8 * 1024 * 1024;
const DEFAULT_TERMINATION_GRACE_MILLISECONDS = 5_000;
const STANDARD_ERROR_TAIL_LENGTH = 4096;
const MAX_REATTACH_NOTIFICATIONS = 512;

export interface CodexClientInfo {
  readonly name: string;
  readonly title?: string | null;
  readonly version: string;
}

export interface CodexAppServerOptions {
  /** The Codex binary. It is looked up on the child's `PATH`, which is the caller's `environment`. */
  readonly executable?: string;
  /** Connect to a running App Server over a private Unix socket instead of launching a child. */
  readonly unixSocket?: string;
  /** Arguments placed before `app-server`, for a launcher that needs them. */
  readonly prefixArguments?: readonly string[];
  /** Arguments placed after `app-server`, such as `-c key=value` overrides. */
  readonly extraArguments?: readonly string[];
  /**
   * Exactly the child's environment. Left out, it is `PATH` and `HOME` from this process and
   * nothing else; the host's environment is never inherited wholesale. A `credential` replaces
   * its own variable here, and `CODEX_HOME` is always the client's.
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
  /**
   * What Codex bills a run to. The client asks the token function once for each child it starts
   * (`start` and every `restart`) and puts the token only in that child's environment.
   */
  readonly credential?: CodexCredential;
  /**
   * The child's `CODEX_HOME`, which must exist; the client never removes it. With a `credential`
   * and no `codexHome`, the client makes a new temporary directory, keeps it across restarts and
   * removes it on close, so no user-level Codex configuration or sign-in reaches the child.
   */
  readonly codexHome?: string;
  /** How long any request waits for its answer, `initialize` included. Defaults to 60 seconds. */
  readonly requestTimeoutMilliseconds?: number;
}

/**
 * Seams for tests: the clock behind request limits, and a pause after a child has spawned.
 *
 * @public
 */
export interface ClientInternals {
  readonly timers?: CodexTimers;
  /** Awaited after each child after the first has spawned and before the client takes it over. */
  readonly afterRestartSpawn?: () => Promise<void>;
}

const internal: {
  start?: (
    options: CodexAppServerOptions,
    internals: ClientInternals,
  ) => Promise<CodexAppServerClient>;
} = {};

/**
 * Starts a client with test seams; never exported from the package root.
 *
 * @public
 */
export function startClientInternal(
  options: CodexAppServerOptions,
  internals: ClientInternals,
): Promise<CodexAppServerClient> {
  const start = internal.start;
  if (start === undefined) return Promise.reject(new Error('The client module is not loaded.'));
  return start(options, internals);
}

/** What `initialize` said about the server. */
export interface CodexServerIdentity extends InitializeResponse {
  /** The release parsed from `userAgent`. */
  readonly version: string;
}

/** One `codex app-server` child, its connection, and the token it was started with. */
interface Session {
  readonly process: ServerTransport;
  readonly connection: JsonRpcConnection;
  readonly redactor: Redactor | undefined;
  /** What the child wrote to standard error, already redacted, cut to its last 4096 characters. */
  readonly standardError: { tail: string };
  /** Set when `restart` replaced this child: its end is then no reason to end the client. */
  retired: boolean;
  server: CodexServerIdentity | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Waits for `promise`, or rejects with the signal's reason as soon as it aborts. */
function until<Value>(promise: Promise<Value>, signal: AbortSignal | undefined): Promise<Value> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = (): void => reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  return Promise.race([promise, aborted]).finally(() =>
    signal.removeEventListener('abort', onAbort),
  );
}

/**
 * A client for a `codex app-server` child process, speaking its JSON-RPC protocol over stdio.
 * `start` spawns the binary and completes the handshake; `close` ends the child. `restart`
 * replaces the child (to renew the credential) and resumes every thread, so thread handles and
 * `closed` outlive any one child.
 */
export class CodexAppServerClient {
  /**
   * Settles when the client has ended: after `close`, or when the current child ends or fails
   * without a restart. A `restart` that replaces the child does not settle it.
   */
  readonly closed: Promise<void>;
  readonly #resolveClosed: () => void;
  readonly #options: CodexAppServerOptions;
  readonly #timers: CodexTimers | undefined;
  readonly #internals: ClientInternals;
  readonly #approvals: CodexApprovalHandlers;
  readonly #report: CodexDiagnosticHook;
  /** Redacts the token of every child that is running. */
  readonly #shield = new Shield();
  readonly #threads = new Map<string, CodexThread>();
  readonly #reattaching = new Map<
    string,
    { notifications: ServerNotification[]; overflow: boolean }
  >();
  /** Aborts, with the reason, when the client ends; it cuts short whatever a restart is waiting on. */
  readonly #lifetime = new AbortController();
  /** Every child process that is running, the current one and any a restart is starting or ending. */
  readonly #processes = new Set<ServerTransport>();
  /** Children being spawned: the process is registered before the client has built a session on it. */
  readonly #spawning = new Set<Promise<ServerTransport>>();
  #session!: Session;
  #closing: Promise<void> | undefined;
  #restarting: Promise<void> | undefined;
  #gate: Promise<void> | undefined;
  #home: string | undefined;
  #ownsHome = false;

  private constructor(options: CodexAppServerOptions, internals: ClientInternals) {
    this.#options = options;
    this.#internals = internals;
    this.#timers = internals.timers;
    this.#approvals = options.approvals ?? {};
    // The one way text from a child leaves in a diagnostic: every payload is redacted here.
    const hook = reporter(options.onDiagnostic);
    this.#report = (diagnostic) => hook(this.#shield.redactValue(diagnostic));
    this.#home = options.codexHome;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.closed = promise;
    this.#resolveClosed = resolve;
  }

  static {
    internal.start = (options, internals) => CodexAppServerClient.#start(options, internals);
  }

  /** Starts the child, runs `initialize` and `initialized`, and checks the server's release. */
  static start(options: CodexAppServerOptions = {}): Promise<CodexAppServerClient> {
    return CodexAppServerClient.#start(options, {});
  }

  static async #start(
    given: CodexAppServerOptions,
    internals: ClientInternals,
  ): Promise<CodexAppServerClient> {
    assertThreadArguments([...(given.prefixArguments ?? []), ...(given.extraArguments ?? [])]);
    assertCredentialOptions(given.credential, given.extraArguments ?? []);
    const credential = given.credential;
    const tokenFunction = credential?.token;
    // `restart` starts children long after `start` returns: it must read what the caller passed
    // now, not whatever the caller's objects hold by then. The token function keeps its receiver.
    const options: CodexAppServerOptions = {
      ...given,
      ...(given.prefixArguments === undefined
        ? {}
        : { prefixArguments: [...given.prefixArguments] }),
      ...(given.extraArguments === undefined ? {} : { extraArguments: [...given.extraArguments] }),
      ...(given.environment === undefined ? {} : { environment: { ...given.environment } }),
      ...(credential === undefined || tokenFunction === undefined
        ? {}
        : {
            credential: { kind: credential.kind, token: () => tokenFunction.call(credential) },
          }),
    };
    if (options.requestTimeoutMilliseconds !== undefined) {
      assertTimeout(options.requestTimeoutMilliseconds, 'requestTimeoutMilliseconds');
    }
    const client = new CodexAppServerClient(options, internals);
    const token =
      options.credential === undefined ? undefined : await readToken(options.credential);
    let session: Session;
    try {
      await client.#prepareHome();
      session = await client.#launch(token);
    } catch (error) {
      await client.#removeHome();
      throw error;
    }
    client.#session = session;
    try {
      await client.#handshake(session);
    } catch (error) {
      await client.close();
      throw error;
    }
    return client;
  }

  /** Makes the client's own `CODEX_HOME` when a credential needs one and the caller gave none. */
  async #prepareHome(): Promise<void> {
    if (this.#home !== undefined || this.#options.credential === undefined) return;
    try {
      this.#home = await mkdtemp(join(tmpdir(), 'codex-app-server-home-'));
    } catch (error) {
      throw new CodexStartError('Could not create a Codex home directory.', { cause: error });
    }
    this.#ownsHome = true;
  }

  async #removeHome(): Promise<void> {
    if (!this.#ownsHome || this.#home === undefined) return;
    this.#ownsHome = false;
    await rm(this.#home, { recursive: true, force: true });
  }

  #childEnvironment(token: string | undefined): Record<string, string> {
    const environment: Record<string, string> = {
      ...(this.#options.environment ?? defaultChildEnvironment()),
    };
    if (this.#home !== undefined) environment['CODEX_HOME'] = this.#home;
    const { credential } = this.#options;
    if (credential !== undefined && token !== undefined) {
      environment[credentialVariable(credential)] = token;
    }
    return environment;
  }

  /** Spawns one child and wires its connection; the handshake is the caller's. */
  async #launch(token: string | undefined, restarting = false): Promise<Session> {
    const { credential } = this.#options;
    const executable = this.#options.executable ?? 'codex';
    const redactor = token === undefined ? undefined : new Redactor(token);
    if (redactor !== undefined) this.#shield.add(redactor);
    // Standard error is redacted as it arrives and only that text is kept, so cutting the tail
    // can never expose a piece of the token.
    const standardError = { tail: '' };
    let serverProcess: ServerTransport;
    // The child is registered the moment it spawns, before a session is built on it, so a close
    // that lands in between still ends it.
    const starting = (
      this.#options.unixSocket !== undefined
        ? connectUnixServer(this.#options.unixSocket, {
            maxLineBytes: this.#options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES,
            handshakeTimeout:
              this.#options.requestTimeoutMilliseconds ?? DEFAULT_REQUEST_TIMEOUT_MILLISECONDS,
          })
        : ServerProcess.start({
            executable,
            arguments: [
              ...(this.#options.prefixArguments ?? []),
              'app-server',
              ...(this.#options.extraArguments ?? []),
              ...(credential === undefined ? [] : credentialArguments(credential)),
            ],
            environment: this.#childEnvironment(token),
            ...(this.#options.cwd === undefined ? {} : { cwd: this.#options.cwd }),
            onStandardError: (text) => {
              const safe = redactor === undefined ? text : redactor.push(text);
              if (safe === '') return;
              standardError.tail = (standardError.tail + safe).slice(-STANDARD_ERROR_TAIL_LENGTH);
              this.#report({ kind: 'standard-error', text: safe });
            },
            terminationGraceMilliseconds:
              this.#options.terminationGraceMilliseconds ?? DEFAULT_TERMINATION_GRACE_MILLISECONDS,
          })
    ).then((child) => {
      this.#processes.add(child);
      return child;
    });
    this.#spawning.add(starting);
    try {
      serverProcess = await starting;
    } catch (error) {
      if (
        this.#options.unixSocket === undefined &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        throw new CodexBinaryNotFoundError(executable, PINNED_CODEX_VERSION, { cause: error });
      }
      throw new CodexStartError(
        this.#options.unixSocket === undefined
          ? `Could not start "${executable}".`
          : 'Could not connect to the Codex App Server Unix socket.',
        { cause: error },
      );
    } finally {
      this.#spawning.delete(starting);
    }
    if (restarting) await this.#internals.afterRestartSpawn?.();
    let session: Session;
    const fileChanges = pendingFileChanges();
    const connection = new JsonRpcConnection({
      input: serverProcess.input,
      output: serverProcess.output,
      maxLineBytes: this.#options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES,
      report: (diagnostic) => this.#report(diagnostic),
      ...(this.#options.requestTimeoutMilliseconds === undefined
        ? {}
        : { requestTimeoutMilliseconds: this.#options.requestTimeoutMilliseconds }),
      ...(this.#timers === undefined ? {} : { timers: this.#timers }),
      redactor: this.#shield,
      // A child that is not the current one has no thread to route to.
      onNotification: (notification) => {
        if (session === this.#session) {
          fileChanges.observe(notification);
          this.#route(notification);
        }
      },
      onServerRequest: (request) => this.#answer(request, fileChanges),
      onClosed: (error) => this.#sessionClosed(session, error),
    });
    session = {
      process: serverProcess,
      connection,
      redactor,
      standardError,
      retired: false,
      server: undefined,
    };
    void this.#failWhenEnded(session);
    return session;
  }

  /** When a child ends for any reason, whatever is still waiting on it fails with its exit status. */
  async #failWhenEnded(session: Session): Promise<void> {
    const { exitCode, signal } = await session.process.closed;
    this.#processes.delete(session.process);
    const { redactor, standardError } = session;
    const held = redactor?.flush() ?? '';
    if (held !== '') {
      standardError.tail = (standardError.tail + held).slice(-STANDARD_ERROR_TAIL_LENGTH);
      this.#report({ kind: 'standard-error', text: held });
    }
    session.connection.fail(
      new CodexProcessExitedError(exitCode, signal, this.#shield.redact(standardError.tail)),
    );
    // The redactor stays in the shield: text the child sent before it ended can still be reported
    // after, and over-redacting an old token is harmless.
  }

  /** What follows a child's connection ending, by whether the child is current, retired or still starting. */
  #sessionClosed(session: Session, error: Error): void {
    if (session.retired) {
      // A restart replaced this child: its turns end, but the handles live on for the new one.
      for (const thread of this.#threads.values()) thread.interruptTurns(error);
      return;
    }
    if (session !== this.#session) {
      void session.process.terminate();
      return;
    }
    this.#lifetime.abort(error);
    for (const thread of this.#threads.values()) thread.failTurns(error);
    this.#threads.clear();
    void this.#shutdown();
  }

  async #handshake(session: Session, signal?: AbortSignal): Promise<void> {
    const clientInfo = this.#options.clientInfo;
    const response = await session.connection.request<InitializeResponse>(
      'initialize',
      {
        clientInfo: {
          name: clientInfo?.name ?? 'lostgradient_codex_app_server',
          title: clientInfo?.title ?? null,
          version: clientInfo?.version ?? '0.0.0',
        },
        capabilities: null,
      },
      signal === undefined ? {} : { signal },
    );
    const version = versionFromUserAgent(response.userAgent);
    if (version === undefined || compareVersions(version, PINNED_CODEX_VERSION) < 0) {
      throw new CodexVersionError(
        PINNED_CODEX_VERSION,
        version,
        this.#shield.redact(response.userAgent),
      );
    }
    if (compareVersions(version, PINNED_CODEX_VERSION) > 0) {
      this.#report({
        kind: 'newer-server',
        requiredVersion: PINNED_CODEX_VERSION,
        actualVersion: version,
      });
    }
    session.server = { ...response, version };
    session.connection.notify('initialized');
  }

  /** What `initialize` returned for the current child, and the release it names. */
  get server(): CodexServerIdentity {
    const { server } = this.#session;
    if (server === undefined) throw new CodexStartError('The client has not finished starting.');
    return server;
  }

  /** The current child's process id, for a caller that supervises or inspects it. */
  get processId(): number | undefined {
    return this.#session.process.pid;
  }

  /**
   * Sends any request by method name: the escape hatch for what the typed helpers do not cover.
   * A thread request that sets the sandbox rejects with a `TypeError` before anything is sent.
   */
  request<Result>(method: string, params?: unknown, options?: RequestOptions): Promise<Result> {
    // `start` has sent the connection's one `initialize`; the server refuses a second.
    if (method === 'initialize') {
      return Promise.reject(new CodexStartError('The connection is already initialized.'));
    }
    let checked: unknown;
    try {
      checked = checkedParameters(method, params);
    } catch (error) {
      return Promise.reject(error as Error);
    }
    const gate = this.#gate;
    if (gate === undefined)
      return this.#session.connection.request<Result>(method, checked, options);
    // A restart is under way: the request goes to the new child, once its threads are resumed.
    return this.#requestAfter<Result>(gate, method, checked, options);
  }

  /**
   * Waits for a restart, then sends. The request's time limit starts when it is made and covers
   * the wait as well as the reply, and a limit that runs out while it waits is reported the same.
   */
  async #requestAfter<Result>(
    gate: Promise<void>,
    method: string,
    params: unknown,
    options: RequestOptions | undefined,
  ): Promise<Result> {
    const limit =
      options?.timeoutMilliseconds ??
      this.#options.requestTimeoutMilliseconds ??
      DEFAULT_REQUEST_TIMEOUT_MILLISECONDS;
    assertTimeout(limit, 'timeoutMilliseconds');
    const started = performance.now();
    await this.#within(
      gate,
      limit,
      () => new CodexRequestTimeoutError(method, limit),
      options?.signal,
    );
    const remaining = Math.max(1, limit - (performance.now() - started));
    try {
      return await this.request<Result>(method, params, {
        ...options,
        timeoutMilliseconds: remaining,
      });
    } catch (error) {
      // Report the limit the caller set, not what was left of it.
      if (error instanceof CodexRequestTimeoutError && error.method === method) {
        throw new CodexRequestTimeoutError(method, limit);
      }
      throw error;
    }
  }

  /** Waits for `promise`, rejecting with `onExpiry()` when `limit` milliseconds pass first. */
  async #within<Value>(
    promise: Promise<Value>,
    limit: number,
    onExpiry: () => Error,
    signal?: AbortSignal,
  ): Promise<Value> {
    const timers = this.#timers ?? realTimers;
    const expired = Promise.withResolvers<never>();
    const handle = timers.setTimeout(() => expired.reject(onExpiry()), limit);
    try {
      return await until(Promise.race([promise, expired.promise]), signal);
    } finally {
      timers.clearTimeout(handle);
    }
  }

  /** One page of the models offered by this App Server for its credential. */
  listModels(cursor?: string): Promise<ModelListResponse> {
    return this.request<ModelListResponse>('model/list', {
      cursor: cursor ?? null,
      includeHidden: false,
    });
  }

  /** What Codex reports about the account it runs as. With a credential supplied, `account` is `null`. */
  readAccount(): Promise<GetAccountResponse> {
    return this.request<GetAccountResponse>('account/read', {});
  }

  /** The account's rate limits. With a credential supplied, Codex refuses with a `CodexRequestError` of -32600. */
  readRateLimits(): Promise<GetAccountRateLimitsResponse> {
    return this.request<GetAccountRateLimitsResponse>('account/rateLimits/read', {});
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

  /** Rejoins an existing native turn if the App Server still has it running. Never starts a turn. */
  async resumeActiveTurn(
    threadId: string,
    turnId: string,
    options?: RequestOptions,
  ): Promise<CodexTurn | undefined> {
    if (this.#reattaching.has(threadId)) {
      throw new Error('A client is already rejoining this Codex thread.');
    }
    const buffered = { notifications: [] as ServerNotification[], overflow: false };
    this.#reattaching.set(threadId, buffered);
    try {
      const thread = await this.resumeThread(threadId, { excludeTurns: false }, options);
      if (buffered.overflow) throw new Error('The Codex turn exceeded the reattach event limit.');
      const turn = thread.activeTurn(turnId);
      if (turn !== undefined) for (const event of buffered.notifications) thread.route(event);
      return turn;
    } finally {
      this.#reattaching.delete(threadId);
    }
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
   * Renews the credential: asks the token function again, starts a new child on the same
   * `CODEX_HOME`, then ends the old one and resumes every thread the client routes with
   * `thread/resume`. The same `CodexThread` objects keep working. Turns and requests in flight on
   * the old child end with `CodexRestartedError`; requests made meanwhile wait for the new child.
   *
   * A token function that fails rejects with `CodexCredentialError` and leaves the old child
   * serving. A new child that fails its handshake ends the client with that error. A thread that
   * cannot be resumed fails alone with its error, after every thread was tried, and `restart`
   * rejects with the first. Calls made while a restart runs share it.
   */
  restart(): Promise<void> {
    if (this.#restarting !== undefined) return this.#restarting;
    const failure = this.#session.connection.failure;
    if (failure !== undefined) return Promise.reject(failure);
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    this.#gate = gate;
    const run = this.#performRestart().finally(() => {
      this.#gate = undefined;
      this.#restarting = undefined;
      release();
    });
    this.#restarting = run;
    return run;
  }

  async #performRestart(): Promise<void> {
    const signal = this.#lifetime.signal;
    const { credential } = this.#options;
    // The token comes before anything stops: a failure here leaves the old child serving.
    // A token function that never settles must not hold the gate for good: it gets the request limit.
    const limit = this.#options.requestTimeoutMilliseconds ?? DEFAULT_REQUEST_TIMEOUT_MILLISECONDS;
    const token =
      credential === undefined
        ? undefined
        : await this.#within(
            readToken(credential),
            limit,
            () =>
              new CodexCredentialError("The credential's token function did not settle in time.", {
                cause: new CodexRequestTimeoutError('credential.token', limit),
              }),
            signal,
          );
    this.#throwIfEnded();
    let fresh: Session;
    try {
      fresh = await this.#launch(token, true);
    } catch (error) {
      throw this.#endWith(error as Error);
    }
    try {
      await this.#handshake(fresh, signal);
    } catch (error) {
      fresh.connection.fail(error as Error);
      await fresh.process.terminate();
      throw this.#endWith(error as Error);
    }
    const failure = this.#session.connection.failure;
    if (failure !== undefined) {
      fresh.connection.fail(failure);
      await fresh.process.terminate();
      throw failure;
    }
    const old = this.#session;
    this.#session = fresh;
    old.retired = true;
    old.connection.fail(new CodexRestartedError());
    // The old child may still be writing the rollouts the resumes read: wait for it to end.
    await old.process.terminate();
    // The client may have ended meanwhile, and its threads with it: nothing is left to resume.
    this.#throwIfEnded();
    await this.#resumeThreads(fresh);
    this.#throwIfEnded();
  }

  #throwIfEnded(): void {
    const failure = this.#session.connection.failure;
    if (failure !== undefined) throw failure;
  }

  /** A restart that cannot go on ends the client with `error`, unless the client had already ended. */
  #endWith(error: Error): Error {
    const failure = this.#session.connection.failure;
    if (failure !== undefined) return failure;
    this.#session.connection.fail(error);
    return error;
  }

  async #resumeThreads(session: Session): Promise<void> {
    let first: Error | undefined;
    for (const thread of this.#threads.values()) {
      try {
        await session.connection.request('thread/resume', { threadId: thread.id });
      } catch (error) {
        // A connection that ended is the client ending, not one thread failing to resume.
        const ended = session.connection.failure;
        if (ended !== undefined) throw ended;
        thread.failTurns(error as Error);
        this.#threads.delete(thread.id);
        first ??= error as Error;
      }
    }
    if (first !== undefined) throw first;
  }

  /**
   * Ends the client: pending requests and open turns fail with `CodexClientClosedError` (no
   * interrupt is sent), the child's input closes, and its process group is ended. A restart in
   * progress is cut short and its new child ended too.
   */
  async close(): Promise<void> {
    const restarting = this.#restarting;
    this.#session.connection.fail(new CodexClientClosedError());
    await Promise.all([this.#shutdown(), restarting?.catch(() => undefined)]);
  }

  /** The one way the client ends: whichever failure comes first starts it, and later ones share it. */
  #shutdown(): Promise<void> {
    this.#closing ??= (async () => {
      try {
        // A child still spawning is registered when its spawn settles; wait for that, then end
        // every child alive on the home: the current one, and a restart's new or old one.
        await Promise.allSettled(this.#spawning);
        await Promise.all([...this.#processes].map((child) => child.terminate()));
        await this.#removeHome();
      } finally {
        this.#resolveClosed();
      }
    })();
    return this.#closing;
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  #adopt(session: CodexThreadSession): CodexThread {
    // The response can be matched in the same read as one whose continuation closed the client;
    // a thread adopted after the threads ended would never be ended.
    const failure = this.#session.connection.failure;
    if (failure !== undefined) throw failure;
    // Rejoining a thread this client already routes returns that same object: it owns the running
    // turns, and a second owner would leave their sequences without notifications.
    const existing = this.#threads.get(session.thread.id);
    if (existing !== undefined) return existing;
    const thread = new CodexThread(this, session, this.#report);
    this.#threads.set(thread.id, thread);
    return thread;
  }

  #route(notification: IncomingNotification): void {
    const { method, params } = notification;
    // A method the pinned protocol does not define is never routed, whatever ids its parameters name.
    if (!isKnownNotificationMethod(method)) {
      this.#report({ kind: 'unhandled-notification', method });
      return;
    }
    if (method === 'serverRequest/resolved' && isRecord(params)) {
      const id = params['requestId'];
      if (typeof id === 'string' || typeof id === 'number') this.#approvals.resolved?.(id);
      return;
    }
    const threadId = isRecord(params) ? params['threadId'] : undefined;
    if (typeof threadId !== 'string') {
      this.#report({ kind: 'unhandled-notification', method });
      return;
    }
    const buffered = this.#reattaching.get(threadId);
    if (buffered !== undefined) {
      if (buffered.notifications.length < MAX_REATTACH_NOTIFICATIONS) {
        buffered.notifications.push(notification as ServerNotification);
      } else {
        buffered.overflow = true;
      }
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

  async #answer(
    request: IncomingRequest,
    fileChanges: ReturnType<typeof pendingFileChanges>,
  ): Promise<RequestOutcome> {
    const { method, params, id } = request;
    if (method === 'item/commandExecution/requestApproval') {
      return this.#decide(
        method,
        this.#approvals.commandExecution,
        isCommandExecutionDecision,
        params,
        { requestId: id },
      );
    }
    if (method === 'item/fileChange/requestApproval') {
      const fileChange = fileChanges.forRequest(params);
      return this.#decide(method, this.#approvals.fileChange, isFileChangeDecision, params, {
        requestId: id,
        ...(fileChange === undefined ? {} : { fileChange }),
      });
    }
    this.#report({ kind: 'unsupported-server-request', method });
    return { error: { code: -32601, message: `Method not found: ${method}` } };
  }

  async #decide<Params, Decision>(
    method: string,
    handler:
      ((params: Params, context: ApprovalContext) => Decision | Promise<Decision>) | undefined,
    isDecision: (value: unknown) => boolean,
    params: unknown,
    context: ApprovalContext,
  ): Promise<RequestOutcome> {
    const declined: RequestOutcome = { result: { decision: 'decline' } };
    if (handler === undefined) return declined;
    let decision: unknown;
    try {
      decision = await handler(params as Params, context);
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
