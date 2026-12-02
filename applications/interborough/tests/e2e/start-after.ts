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
