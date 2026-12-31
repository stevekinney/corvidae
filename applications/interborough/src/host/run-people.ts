/**
 * Everyone whose work is in a run: whoever it belongs to, whoever shaped it, and whoever wrote in
 * the chat it sends. `undefined` when they aren't all known, or on a host with members when nobody
 * is named for the run at all. On a host with one person Bureau names nobody but them, or an API
 * key that set the work off or changed it.
 *
 * @module run-people
 */
export function everyoneIn(
  shared: boolean,
  owner: string | undefined,
  shapedBy: readonly string[] | undefined,
  chat: readonly string[],
): readonly string[] | undefined {
  if (shapedBy === undefined || (shared && shapedBy.length === 0)) return undefined;
  // No membership resolves from '', so a run nobody owns is refused with everyone else's check.
  return [...new Set([owner ?? '', ...shapedBy, ...chat])].toSorted();
}
