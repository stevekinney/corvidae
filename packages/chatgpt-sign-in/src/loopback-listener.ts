import type { Server } from 'node:http';
import { createServer } from 'node:http';

import { ChatgptSignInError } from './errors.ts';

export interface LoopbackListener {
  /** The port the listener accepts on; pass it to `begin` as `redirectPort`. */
  port: number;
  /**
   * Names the `state` the browser must bring back. Call it with `attempt.state` once `begin`
   * returns; until then every callback request is refused, as is one with another state.
   */
  expectState(state: string): void;
  /**
   * Settles with the callback's query once the browser reaches `/auth/callback` with the expected
   * state (an `error` callback included, so `complete` reports it). Rejects with a
   * `ChatgptSignInError` (`listener_timeout`, `listener_aborted` or `listener_closed`) when the
   * lifetime ends, the signal aborts or `close()` is called first.
   */
  callback: Promise<URLSearchParams>;
  /** Stops accepting and releases the port. Safe to call more than once. */
  close(): Promise<void>;
}

export interface LoopbackListenerOptions {
  /** Defaults to 0, which picks a free port. */
  port?: number;
  /** The page the browser shows after a successful callback. */
  responseHtml?: string;
  /** The page the browser shows after a callback that carries an error. */
  failureHtml?: string;
  /** Rejects `callback` and releases the port when it aborts. */
  signal?: AbortSignal;
  /** How long the listener waits for the callback. Defaults to ten minutes, like a pending attempt. */
  lifetimeMilliseconds?: number;
  /** Waits the lifetime out. Defaults to a timer that `close()` clears; tests inject their own. */
  wait?: (milliseconds: number) => Promise<void>;
}

const defaultLifetime = 10 * 60_000;
const defaultPage =
  '<!doctype html><meta charset="utf-8"><title>Signed in</title><p>You can close this window and return to the application.</p>';
const defaultFailurePage =
  '<!doctype html><meta charset="utf-8"><title>Sign-in failed</title><p>The sign-in was not completed. You can close this window and try again in the application.</p>';
const refusedPage =
  '<!doctype html><meta charset="utf-8"><title>Sign-in refused</title><p>This request does not belong to the sign-in in progress.</p>';

/**
 * Listens on 127.0.0.1 only, for the one request OpenAI redirects the browser to. It uses Node APIs
 * only, so it runs on Node and Bun; the callback promise settles once and later requests get 404.
 */
export async function startLoopbackListener(
  options: LoopbackListenerOptions = {},
): Promise<LoopbackListener> {
  let deliver: (query: URLSearchParams) => void = () => undefined;
  let fail: (error: ChatgptSignInError) => void = () => undefined;
  const callback = new Promise<URLSearchParams>((resolve, reject) => {
    deliver = resolve;
    fail = reject;
  });
  // A listener closed before anyone awaits `callback` is not an unhandled rejection.
  callback.catch(() => undefined);
  let settled = false;
  let expectedState: string | undefined;
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method !== 'GET' || url.pathname !== '/auth/callback' || settled) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    const state = url.searchParams.get('state');
    if (expectedState === undefined || state !== expectedState) {
      response
        .writeHead(400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        .end(refusedPage);
      return;
    }
    settled = true;
    const failed = url.searchParams.has('error');
    response
      .writeHead(failed ? 400 : 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      })
      .end(
        failed
          ? (options.failureHtml ?? defaultFailurePage)
          : (options.responseHtml ?? defaultPage),
      );
    deliver(url.searchParams);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('The loopback listener has no port.');
  }

  let closing: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function end(error: ChatgptSignInError | undefined): Promise<void> {
    if (!settled && error !== undefined) {
      settled = true;
      fail(error);
    }
    settled = true;
    if (timer !== undefined) clearTimeout(timer);
    closing ??= new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closing;
  }

  const lifetime = options.lifetimeMilliseconds ?? defaultLifetime;
  const timedOut = () =>
    end(new ChatgptSignInError('listener_timeout', 'The sign-in callback never arrived.'));
  if (options.wait === undefined) {
    timer = setTimeout(() => void timedOut(), lifetime);
    timer.unref();
  } else void options.wait(lifetime).then(() => void timedOut());
  const { signal } = options;
  if (signal !== undefined) {
    const aborted = () =>
      void end(new ChatgptSignInError('listener_aborted', 'The sign-in was cancelled.'));
    if (signal.aborted) aborted();
    else signal.addEventListener('abort', aborted, { once: true });
  }

  return {
    port: address.port,
    expectState(state) {
      expectedState = state;
    },
    callback,
    close: () => end(new ChatgptSignInError('listener_closed', 'The listener was closed.')),
  };
}
