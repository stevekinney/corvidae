/**
 * Starts a fixture only after its dependency has completed construction.
 *
 * E2E hosts use independent homes, but their initial SQLite/Bun setup is not
 * safe to overlap. Keeping the dependency explicit lets later fixture work
 * still overlap with the dependent host once construction has settled.
 */
export async function startAfter<T>(
  dependency: Promise<unknown>,
  start: () => Promise<T>,
): Promise<T> {
  await dependency;
  return start();
}

/**
 * Serializes host construction while allowing the work that follows each host's
 * construction to proceed independently. A failed construction releases the
 * next one, so fixture cleanup can still settle every scheduled startup.
 */
export function createHostStartupQueue(): <T>(start: () => Promise<T>) => Promise<T> {
  let previous: Promise<void> = Promise.resolve();
  return <T>(start: () => Promise<T>): Promise<T> => {
    const scheduled = previous.then(start);
    previous = scheduled.then(
      () => undefined,
      () => undefined,
    );
    return scheduled;
  };
}
