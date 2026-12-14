import { describe, expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';

import {
  JsonRpcConnection,
  type ConnectionOptions,
  type IncomingNotification,
  type IncomingRequest,
  type RequestOutcome,
} from './connection.ts';
import { Redactor } from './credential.ts';
import type { CodexDiagnostic } from './diagnostics.ts';
import { leaksPartOf } from './error-text.test-support.ts';
import {
  CodexLineLimitError,
  CodexProcessExitedError,
  CodexRequestError,
  CodexRequestTimeoutError,
} from './errors.ts';
import { ManualTimers } from './manual-timers.test-support.ts';

/** A connection wired to in-memory streams, with the test standing in for the server. */
function harness(maxLineBytes = 1024 * 1024, extra: Partial<ConnectionOptions> = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const diagnostics: CodexDiagnostic[] = [];
  const notifications: IncomingNotification[] = [];
  const serverRequests: IncomingRequest[] = [];
  const closures: Error[] = [];
  const written: Record<string, unknown>[] = [];
  output.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) {
      if (line !== '') written.push(JSON.parse(line) as Record<string, unknown>);
    }
  });
  const connection = new JsonRpcConnection({
    input,
    output,
    maxLineBytes,
    report: (diagnostic) => diagnostics.push(diagnostic),
    onNotification: (notification) => notifications.push(notification),
    onServerRequest: async (request): Promise<RequestOutcome> => {
      serverRequests.push(request);
      return { result: { echoed: request.method } };
    },
    onClosed: (error) => closures.push(error),
    ...extra,
  });
  const serve = (...messages: unknown[]): void => {
    for (const message of messages) input.write(`${JSON.stringify(message)}\n`);
  };
  return {
    connection,
    diagnostics,
    notifications,
    serverRequests,
    closures,
    written,
    serve,
    input,
    output,
  };
}

describe('request and response interleavings', () => {
  test('a response for an aborted request is dropped with no diagnostic', async () => {
    const { connection, diagnostics, serve } = harness();
    const controller = new AbortController();
    const pending = connection.request('thread/start', {}, { signal: controller.signal });
    const reason = new Error('caller gave up');
    controller.abort(reason);
    expect(await rejectionOf(pending)).toBe(reason);
    serve({ id: 1, result: {} });
    const next = connection.request('thread/start');
    serve({ id: 2, result: { ok: true } });
    expect(await next).toEqual({ ok: true });
    expect(diagnostics).toEqual([]);
  });

  test('responses out of order reach their own callers', async () => {
    const { connection, serve } = harness();
    const first = connection.request<string>('first');
    const second = connection.request<string>('second');
    serve({ id: 2, result: 'second answer' }, { id: 1, result: 'first answer' });
    expect(await first).toBe('first answer');
    expect(await second).toBe('second answer');
  });

  test('a notification between a request and its response is delivered before the request settles', async () => {
    const { connection, notifications, serve } = harness();
    let notifiedBeforeSettling = false;
    const pending = connection.request('turn/start').then(() => {
      notifiedBeforeSettling = notifications.length === 1;
    });
    serve({ method: 'item/started', params: { threadId: 't' } }, { id: 1, result: {} });
    await pending;
    expect(notifiedBeforeSettling).toBe(true);
  });

  test('a failure rejects every pending request with that error', async () => {
    const { connection, closures } = harness();
    const pending = connection.request('turn/start');
    const exited = new CodexProcessExitedError(1, null, '');
    connection.fail(exited);
    expect(await rejectionOf(pending)).toBe(exited);
    expect(await rejectionOf(connection.request('turn/start'))).toBe(exited);
    expect(closures).toEqual([exited]);
  });

  test('a broken pipe on the child input does not pre-empt the typed reason', async () => {
    const { connection, output, closures } = harness();
    const pending = connection.request('turn/start');
    output.emit('error', new Error('write EPIPE'));
    expect(closures).toEqual([]);
    const exited = new CodexProcessExitedError(1, null, '');
    connection.fail(exited);
    expect(await rejectionOf(pending)).toBe(exited);
  });

  test('a JSON-RPC error response rejects with a typed request error', async () => {
    const { connection, serve } = harness();
    const pending = connection.request('turn/steer');
    serve({ id: 1, error: { code: -32600, message: 'No matching active turn' } });
    const error = await pending.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CodexRequestError);
    expect((error as CodexRequestError).code).toBe(-32600);
  });
});

describe('server-initiated requests', () => {
  test('are answered with the handler outcome under the same id', async () => {
    const { serverRequests, written, serve } = harness();
    serve({ id: 'approval-7', method: 'item/fileChange/requestApproval', params: {} });
    await waitUntil(() => written.length === 1, { message: 'the answer to the server request' });
    expect(serverRequests).toHaveLength(1);
    expect(written).toEqual([
      { id: 'approval-7', result: { echoed: 'item/fileChange/requestApproval' } },
    ]);
  });
});

describe('malformed input', () => {
  test('a line that is not JSON is reported and skipped', async () => {
    const { connection, diagnostics, serve, input } = harness();
    input.write('this is not json\n');
    const pending = connection.request('x');
    serve({ id: 1, result: 1 });
    expect(await pending).toBe(1);
    expect(diagnostics.map((diagnostic) => diagnostic.kind)).toEqual(['invalid-json']);
  });

  test('a message with neither method nor id is reported and skipped', async () => {
    const { diagnostics, serve } = harness();
    serve({ params: {} }, [1, 2], 'text');
    await waitUntil(() => diagnostics.length === 3, { message: 'three diagnostics' });
    expect(diagnostics.map((diagnostic) => diagnostic.kind)).toEqual([
      'invalid-message',
      'invalid-message',
      'invalid-message',
    ]);
  });

  test('a response for an unknown id is reported and skipped', async () => {
    const { diagnostics, serve } = harness();
    serve({ id: 99, result: {} });
    await waitUntil(() => diagnostics.length === 1, { message: 'a diagnostic' });
    expect(diagnostics).toEqual([{ kind: 'unknown-response', id: 99 }]);
  });

  test('a line split across two chunks and two lines in one chunk are both parsed', async () => {
    const { connection, notifications, input } = harness();
    const pending = connection.request('x');
    input.write('{"method":"a","par');
    input.write('ams":{}}\n{"method":"b"}\n{"id":1,"result":true}\n');
    expect(await pending).toBe(true);
    expect(notifications.map((notification) => notification.method)).toEqual(['a', 'b']);
  });

  test('a line longer than the limit closes the connection with a typed error', async () => {
    const { connection, closures, input } = harness(16);
    const pending = connection.request('x');
    input.write(`{"method":"${'a'.repeat(32)}"}\n`);
    expect(await rejectionOf(pending)).toBeInstanceOf(CodexLineLimitError);
    expect(closures).toHaveLength(1);
    expect(closures[0]).toBeInstanceOf(CodexLineLimitError);
  });
});

describe('request time limits', () => {
  test('an unanswered request rejects with a typed error naming its method and limit', async () => {
    const timers = new ManualTimers();
    const { connection } = harness(undefined, { timers, requestTimeoutMilliseconds: 250 });
    const pending = connection.request('thread/start');
    expect(timers.delays).toEqual([250]);
    timers.fire();
    const error = await rejectionOf(pending);
    expect(error).toBeInstanceOf(CodexRequestTimeoutError);
    expect((error as CodexRequestTimeoutError).method).toBe('thread/start');
    expect((error as CodexRequestTimeoutError).timeoutMilliseconds).toBe(250);
  });

  test('the default limit is 60 seconds, and a limit named on the request replaces it', async () => {
    const timers = new ManualTimers();
    const { connection } = harness(undefined, { timers });
    void rejectionOf(connection.request('a'));
    void rejectionOf(connection.request('b', undefined, { timeoutMilliseconds: 5 }));
    expect(timers.delays).toEqual([60_000, 5]);
    timers.fire();
  });

  test('a late response is dropped with no diagnostic, and the connection stays usable', async () => {
    const timers = new ManualTimers();
    const { connection, diagnostics, serve } = harness(undefined, { timers });
    const slow = connection.request('thread/start');
    timers.fire();
    await rejectionOf(slow);
    serve({ id: 1, result: {} });
    const next = connection.request('thread/start');
    serve({ id: 2, result: { ok: true } });
    expect(await next).toEqual({ ok: true });
    expect(diagnostics).toEqual([]);
  });

  test('an answered request clears its timer', async () => {
    const timers = new ManualTimers();
    const { connection, serve } = harness(undefined, { timers });
    const answered = connection.request('x');
    serve({ id: 1, result: 1 });
    expect(await answered).toBe(1);
    expect(timers.pending.size).toBe(0);
  });

  test('an aborted request and a failed connection clear their timers', async () => {
    const timers = new ManualTimers();
    const { connection } = harness(undefined, { timers });
    const controller = new AbortController();
    const aborted = rejectionOf(connection.request('x', undefined, { signal: controller.signal }));
    const failing = rejectionOf(connection.request('y'));
    controller.abort(new Error('gave up'));
    await aborted;
    connection.fail(new CodexProcessExitedError(1, null, ''));
    await failing;
    expect(timers.pending.size).toBe(0);
  });

  test('a limit that is not a positive finite number rejects with a TypeError', async () => {
    const { connection } = harness();
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, '10' as unknown as number]) {
      expect(
        await rejectionOf(connection.request('x', undefined, { timeoutMilliseconds: bad })),
      ).toBeInstanceOf(TypeError);
    }
  });

  test('a secret straddling the preview cut of a bad line leaves no piece of it in the diagnostic', () => {
    const secret = 'sentinel-token-5c0f7e2a';
    const { diagnostics, input } = harness(undefined, { redactor: new Redactor(secret) });
    // The 200 character preview would keep the first 8 characters of the secret.
    input.write(`${'a'.repeat(192)}${secret}${'b'.repeat(50)}\n`);
    expect(diagnostics.map((diagnostic) => diagnostic.kind)).toEqual(['invalid-json']);
    expect(leaksPartOf(JSON.stringify(diagnostics), secret)).toBe(false);
  });

  test('a secret in a server error never reaches the typed request error', async () => {
    const { connection, serve } = harness(undefined, { redactor: new Redactor('s3cret') });
    const pending = connection.request('initialize');
    serve({ id: 1, error: { code: -32600, message: 'refused s3cret', data: { echo: 's3cret' } } });
    const error = (await rejectionOf(pending)) as CodexRequestError;
    expect(error.message).toBe('initialize failed with -32600: refused [redacted]');
    expect(error.data).toEqual({ echo: '[redacted]' });
  });

  test('a secret nested twelve levels deep in a server error data is redacted', async () => {
    const secret = 'sentinel-token-5c0f7e2a';
    const { connection, serve } = harness(undefined, { redactor: new Redactor(secret) });
    const pending = connection.request('initialize');
    let nested: unknown = { echo: secret, list: [secret] };
    for (let level = 0; level < 12; level += 1) nested = { level: nested };
    serve({ id: 1, error: { code: -32600, message: 'refused', data: nested } });
    const error = (await rejectionOf(pending)) as CodexRequestError;
    expect(leaksPartOf(JSON.stringify(error.data), secret)).toBe(false);
  });

  test('a cyclic value is redacted without looping', () => {
    const redactor = new Redactor('s3cret');
    const cyclic: Record<string, unknown> = { text: 's3cret' };
    cyclic['self'] = cyclic;
    const shown = redactor.redactValue(cyclic);
    expect(shown['text']).toBe('[redacted]');
    expect(shown['self']).toBe(shown);
  });
});
