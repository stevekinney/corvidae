import type { Readable, Writable } from 'node:stream';

import { assertTimeout, type Redactor } from './credential.ts';
import { preview, type CodexDiagnosticHook } from './diagnostics.ts';
import { CodexRequestError, CodexRequestTimeoutError } from './errors.ts';
import { LineSplitter } from './line-splitter.ts';

type RequestId = string | number;

/** How long a request waits for its answer unless told otherwise. */
export const DEFAULT_REQUEST_TIMEOUT_MILLISECONDS = 60_000;

/** The clock behind request time limits; a test passes its own so no test waits in real time. */
export interface CodexTimers {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realTimers: CodexTimers = {
  setTimeout: (callback, milliseconds) => {
    const handle = setTimeout(callback, milliseconds);
    // A request in flight is held open by the child's pipes; its time limit alone keeps nothing alive.
    handle.unref();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface IncomingNotification {
  readonly method: string;
  readonly params: unknown;
}

export interface IncomingRequest extends IncomingNotification {
  readonly id: RequestId;
}

/** What answers a server-initiated request: a result, or an error that goes back as JSON-RPC. */
export type RequestOutcome =
  | { readonly result: unknown }
  | { readonly error: { readonly code: number; readonly message: string } };

export interface ConnectionOptions {
  /** The child's standard output. */
  readonly input: Readable;
  /** The child's standard input. */
  readonly output: Writable;
  readonly maxLineBytes: number;
  readonly report: CodexDiagnosticHook;
  readonly onNotification: (notification: IncomingNotification) => void;
  readonly onServerRequest: (request: IncomingRequest) => Promise<RequestOutcome>;
  /** Called once, with the reason, when a line is too long, a stream errors, or `fail` runs. */
  readonly onClosed: (error: Error) => void;
  /** The limit for a request that names none. Defaults to 60 seconds. */
  readonly requestTimeoutMilliseconds?: number;
  readonly timers?: CodexTimers;
  /** Scrubs a secret out of what the server says before it becomes an error. */
  readonly redactor?: Pick<Redactor, 'redact' | 'redactValue'>;
}

export interface RequestOptions {
  readonly signal?: AbortSignal;
  /** Rejects with `CodexRequestTimeoutError` when no answer comes in this long. Defaults to the client's limit. */
  readonly timeoutMilliseconds?: number;
}

interface Pending {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly detach: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === 'string' || typeof value === 'number';
}

/**
 * JSON-RPC 2.0 over newline-delimited JSON, with the `jsonrpc` field left off the wire as the
 * App Server does. Everything inbound that is not understood is reported and skipped; the
 * connection ends only when a line is too long, a stream errors, or the owner calls `fail` (the
 * process wrapper does, once the child's streams have closed).
 */
export class JsonRpcConnection {
  readonly #options: ConnectionOptions;
  readonly #pending = new Map<RequestId, Pending>();
  /** Ids the caller gave up on: their late responses are expected and dropped without a diagnostic. */
  readonly #abandoned = new Set<RequestId>();
  readonly #splitter: LineSplitter;
  #nextId = 1;
  #failure: Error | undefined;

  constructor(options: ConnectionOptions) {
    this.#options = options;
    this.#splitter = new LineSplitter(options.maxLineBytes);
    options.input.on('data', (chunk: Uint8Array | string) => this.#receive(chunk));
    options.input.on('error', (error: Error) => this.fail(error));
    // A broken pipe on the child's input means the child is ending; the owner's `fail`, with the
    // child's exit status, is the typed reason every waiter should see, so the first error is not it.
    options.output.on('error', () => {});
  }

  get failure(): Error | undefined {
    return this.#failure;
  }

  request<Result>(method: string, params?: unknown, options: RequestOptions = {}): Promise<Result> {
    if (this.#failure !== undefined) return Promise.reject(this.#failure);
    const { signal } = options;
    const timeoutMilliseconds =
      options.timeoutMilliseconds ??
      this.#options.requestTimeoutMilliseconds ??
      DEFAULT_REQUEST_TIMEOUT_MILLISECONDS;
    try {
      assertTimeout(timeoutMilliseconds, 'timeoutMilliseconds');
    } catch (error) {
      return Promise.reject(error);
    }
    if (signal?.aborted === true) return Promise.reject(signal.reason);
    const id = this.#nextId++;
    const timers = this.#options.timers ?? realTimers;
    return new Promise<Result>((resolve, reject) => {
      const giveUp = (reason: unknown): void => {
        // The late response, if one comes, is expected: drop it without a diagnostic.
        if (this.#pending.delete(id)) this.#abandoned.add(id);
        detach();
        reject(reason);
      };
      const onAbort = (): void => giveUp(signal?.reason);
      const timer = timers.setTimeout(
        () => giveUp(new CodexRequestTimeoutError(method, timeoutMilliseconds)),
        timeoutMilliseconds,
      );
      const detach = (): void => {
        signal?.removeEventListener('abort', onAbort);
        timers.clearTimeout(timer);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        detach,
      });
      this.#write({ id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.#failure !== undefined) return;
    this.#write({ method, ...(params === undefined ? {} : { params }) });
  }

  respond(id: RequestId, outcome: RequestOutcome): void {
    if (this.#failure !== undefined) return;
    this.#write({ id, ...outcome });
  }

  /** Ends the connection: every pending request rejects with `error`. Only the first call counts. */
  fail(error: Error): void {
    if (this.#failure !== undefined) return;
    this.#failure = error;
    for (const pending of this.#pending.values()) {
      pending.detach();
      pending.reject(error);
    }
    this.#pending.clear();
    this.#abandoned.clear();
    this.#options.onClosed(error);
  }

  #write(message: object): void {
    this.#options.output.write(`${JSON.stringify(message)}\n`);
  }

  #receive(chunk: Uint8Array | string): void {
    let lines: string[];
    try {
      lines = this.#splitter.push(chunk);
    } catch (error) {
      this.fail(error as Error);
      return;
    }
    for (const line of lines) {
      if (this.#failure !== undefined) return;
      this.#dispatch(line);
    }
  }

  /** The whole line is redacted before it is cut, so a secret the cut falls inside is not left in part. */
  #preview(line: string): string {
    return preview(this.#redacted(line));
  }

  #redacted(text: string): string {
    return this.#options.redactor?.redact(text) ?? text;
  }

  #dispatch(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch (error) {
      this.#options.report({
        kind: 'invalid-json',
        line: this.#preview(line),
        // The parser's message quotes a cut of the line, which could end inside a secret: for a
        // line that holds one, the message is withheld.
        reason:
          this.#redacted(line) !== line
            ? 'The line is not JSON; the parser message is withheld because the line holds a secret.'
            : error instanceof Error
              ? error.message
              : String(error),
      });
      return;
    }
    if (!isRecord(message)) {
      this.#options.report({ kind: 'invalid-message', line: this.#preview(line) });
      return;
    }
    const { id, method } = message;
    if (typeof method === 'string' && isRequestId(id)) {
      void this.#answer({ id, method, params: message['params'] });
    } else if (typeof method === 'string') {
      this.#options.onNotification({ method, params: message['params'] });
    } else if (isRequestId(id) && ('result' in message || 'error' in message)) {
      this.#settle(id, message);
    } else {
      this.#options.report({ kind: 'invalid-message', line: this.#preview(line) });
    }
  }

  #settle(id: RequestId, message: Record<string, unknown>): void {
    const pending = this.#pending.get(id);
    if (pending === undefined) {
      if (!this.#abandoned.delete(id)) this.#options.report({ kind: 'unknown-response', id });
      return;
    }
    this.#pending.delete(id);
    pending.detach();
    const error = message['error'];
    if (isRecord(error)) {
      const code = typeof error['code'] === 'number' ? error['code'] : -32603;
      const text = typeof error['message'] === 'string' ? error['message'] : 'Unknown error';
      const { redactor } = this.#options;
      pending.reject(
        new CodexRequestError(
          pending.method,
          code,
          redactor?.redact(text) ?? text,
          redactor?.redactValue(error['data']) ?? error['data'],
        ),
      );
    } else {
      pending.resolve(message['result']);
    }
  }

  async #answer(request: IncomingRequest): Promise<void> {
    let outcome: RequestOutcome;
    try {
      outcome = await this.#options.onServerRequest(request);
    } catch (error) {
      outcome = {
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      };
    }
    this.respond(request.id, outcome);
  }
}
