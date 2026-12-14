import type { Readable, Writable } from 'node:stream';

import { preview, type CodexDiagnosticHook } from './diagnostics.ts';
import { CodexRequestError } from './errors.ts';
import { LineSplitter } from './line-splitter.ts';

type RequestId = string | number;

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
}

export interface RequestOptions {
  readonly signal?: AbortSignal;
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
    if (signal?.aborted === true) return Promise.reject(signal.reason);
    const id = this.#nextId++;
    return new Promise<Result>((resolve, reject) => {
      const onAbort = (): void => {
        if (this.#pending.delete(id)) this.#abandoned.add(id);
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        detach: () => signal?.removeEventListener('abort', onAbort),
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

  #dispatch(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch (error) {
      this.#options.report({
        kind: 'invalid-json',
        line: preview(line),
        reason: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (!isRecord(message)) {
      this.#options.report({ kind: 'invalid-message', line: preview(line) });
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
      this.#options.report({ kind: 'invalid-message', line: preview(line) });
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
      pending.reject(new CodexRequestError(pending.method, code, text, error['data']));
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
