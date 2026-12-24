// ---------------------------------------------------------------------------
// One run of a LongPollWorker, and the server session that run holds
// ---------------------------------------------------------------------------

/** A session the server granted. `lost` aborts once the worker may no longer use it. */
export type WorkerSession = { id: string; token: string; lost: AbortController };

/** What the server said about a session: it holds it, it does not, or why that is unknown. */
export type SessionState = 'held' | 'gone' | { unknown: string };

type RegistrationWaiter = PromiseWithResolvers<void> & { reported: Promise<void> };

const STOPPED = 'LongPollWorker stopped before registration completed';

/**
 * The life of one `start()` or `connect()`, until it is stopped. A worker restarted without
 * awaiting `stop()` gets a new run, so the old one can neither poll nor touch the new session.
 */
export class LongPollRun {
  readonly controller = new AbortController();
  session: WorkerSession | null = null;
  inFlight = 0;
  /** Whether a registration that fails for the moment is tried again. */
  retries: boolean;
  #next: RegistrationWaiter | null = null;

  constructor(retries: boolean) {
    this.retries = retries;
  }

  /**
   * Settles with the next registration: resolves once accepted, rejects once refused or once
   * stop() has ended the run by the time the acceptance is reported. Everyone waiting on the same
   * registration gets the same promise.
   */
  nextRegistration(): Promise<void> {
    if (this.#next === null) {
      const waiter = Promise.withResolvers<void>();
      this.#next = { ...waiter, reported: waiter.promise.then(() => this.assertActive()) };
    }
    return this.#next.reported;
  }

  /** Throw if stop() has ended this run, which the caller cannot report as a success. */
  assertActive(): void {
    if (this.controller.signal.aborted) throw new Error(STOPPED);
  }

  accept(session: WorkerSession): void {
    this.session = session;
    this.retries = true;
    this.#take()?.resolve();
  }

  refuse(refusal: string): void {
    this.#reject(`LongPollWorker registration failed: ${refusal}`);
  }

  /** Forget a session the server no longer holds, unless a newer one has replaced it. */
  lose(session: WorkerSession): void {
    if (this.session !== session) return;
    this.session = null;
    session.lost.abort();
  }

  end(): void {
    this.controller.abort();
    this.#reject(STOPPED);
  }

  #reject(message: string): void {
    this.#take()?.reject(new Error(message));
  }

  #take(): RegistrationWaiter | null {
    const waiter = this.#next;
    this.#next = null;
    return waiter;
  }
}

/**
 * Whether an answer to a poll or a session heartbeat says the session itself is gone. A draining
 * session is also answered 409, and is still held.
 */
export async function isSessionGone(response: Response): Promise<boolean> {
  if (response.status === 404 || response.status === 410) return true;
  if (response.status !== 409) return false;
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
  return body?.code === 'stale_session';
}

/** Renew the session's lease, which also asks whether the server still holds the session. */
export async function renewSession(
  url: string,
  headers: Record<string, string> | undefined,
  signal: AbortSignal,
): Promise<SessionState> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
      signal,
    });
    if (response.ok) return 'held';
    if (await isSessionGone(response)) return 'gone';
    return { unknown: `HTTP ${String(response.status)}` };
  } catch {
    return { unknown: 'the server could not be reached' };
  }
}
