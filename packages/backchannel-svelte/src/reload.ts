/** What one reload tells the application. */
export type Reload = {
  /** The subscription operation whose events were missed. */
  readonly operation: string;
  /** The input it was subscribed with. */
  readonly input: unknown;
  /** The cursor the subscription continues from. */
  readonly cursor: string;
};

/**
 * Reads the state again after events were missed. Resolve to the cursor the snapshot was read at
 * (its `head`) and the subscription continues from there, so no event is applied twice; resolve to
 * nothing and it continues from the reload's cursor. A rejection is retried, and no later event is
 * handed on until one attempt succeeds.
 */
export type ReloadHandler<Argument> = (
  argument: Argument,
) => Promise<string | void> | string | void;

/** How a host treats a reload. */
export type ReloadPolicy = {
  /** Handles the reload of any subscription that has no handler of its own. */
  readonly onReload?: ReloadHandler<Reload> | undefined;
  /** Told of each failed attempt. */
  readonly onReloadError?: ((error: unknown) => void) | undefined;
  /** Milliseconds before the next attempt, after `failures` of them. */
  readonly reloadRetryDelay?: ((failures: number) => number) | undefined;
};

const doubling = (failures: number): number => Math.min(30_000, 1_000 * 2 ** failures);

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  const waited = Promise.withResolvers<void>();
  const timer = setTimeout(waited.resolve, milliseconds);
  signal.addEventListener('abort', () => waited.resolve(), { once: true });
  return waited.promise.finally(() => clearTimeout(timer));
}

/**
 * Attempts the handler until it succeeds. Returns the cursor to continue from, or `undefined` when
 * the signal aborted first, in which case nothing may be remembered as reloaded.
 */
export async function reloadUntilDone(
  attempt: () => Promise<string | void> | string | void,
  cursor: string,
  policy: ReloadPolicy,
  signal: AbortSignal,
): Promise<string | undefined> {
  const delay = policy.reloadRetryDelay ?? doubling;
  for (let failures = 0; !signal.aborted; failures += 1) {
    try {
      const head = await attempt();
      if (signal.aborted) return undefined;
      return typeof head === 'string' ? head : cursor;
    } catch (error) {
      policy.onReloadError?.(error);
      await pause(delay(failures), signal);
    }
  }
  return undefined;
}
