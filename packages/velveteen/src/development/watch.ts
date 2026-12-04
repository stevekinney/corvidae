import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** Modification time and size by file path. */
export type Snapshot = Map<string, string>;

/**
 * Describe every file under `projectDirectory`, apart from installed packages and dot entries, and
 * every file in `extraFiles`. The development command polls these snapshots because Bun's recursive
 * `fs.watch` drops events for files saved in place.
 */
export async function takeSnapshot(
  projectDirectory: string,
  extraFiles: Iterable<string>,
): Promise<Snapshot> {
  const snapshot: Snapshot = new Map();
  const record = async (path: string) => {
    // A file can disappear between being listed and being read.
    const information = await stat(path).catch(() => undefined);
    if (information?.isFile())
      snapshot.set(path, `${information.mtimeMs}:${information.size}`);
  };
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      () => [],
    );
    const sources = entries.filter(
      (entry) => !entry.name.startsWith(".") && entry.name !== "node_modules",
    );
    await Promise.all(
      sources.map((entry) => {
        const path = join(directory, entry.name);
        return entry.isDirectory() ? visit(path) : record(path);
      }),
    );
  };
  await visit(projectDirectory);
  await Promise.all([...extraFiles].map(record));
  return snapshot;
}

/** Paths that were added, removed or rewritten between two snapshots. */
export function changedPaths(before: Snapshot, after: Snapshot): string[] {
  const changed = [...after]
    .filter(([path, description]) => before.get(path) !== description)
    .map(([path]) => path);
  for (const path of before.keys()) if (!after.has(path)) changed.push(path);
  return changed;
}
