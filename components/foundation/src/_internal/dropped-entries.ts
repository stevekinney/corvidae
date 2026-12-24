/**
 * What `DropZone` and `FileUpload` read from a drop, folders included (COR-3477). A browser gives a
 * folder's files only through the directory entries of `webkitGetAsEntry`, and only while the drop
 * event is being handled, so `captureDroppedSources` runs in the handler and `walkDroppedSources`
 * reads afterwards.
 */

/** A file and where it sat: `skill/docs/deep/a.md` inside a dropped folder, or the name alone. */
export type FileWithPath = {
  /** The file itself. */
  file: File;
  /** Where it sat, from the folder that was dropped or chosen; the name alone for a loose file. */
  path: string;
};

/** One top-level thing a drop carried. */
export type DroppedSource =
  | { path: string; directory: false; file: File }
  | { path: string; directory: true; entry: FileSystemDirectoryEntry };

/** One file the walk reached. No `file` means reading it, or the folder at `path`, failed. */
export type ReadResult = { path: string; file?: File };

/**
 * Lists what a drop carried. Call it while the `drop` event is being handled: the items empty as
 * soon as the handler returns.
 */
export function captureDroppedSources(
  dataTransfer: DataTransfer | null | undefined,
): DroppedSource[] {
  const plain = (file: File): DroppedSource => ({ path: file.name, directory: false, file });
  const sources: DroppedSource[] = [];
  for (const item of Array.from(dataTransfer?.items ?? [])) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry?.() ?? null;
    if (entry && isDirectoryEntry(entry)) {
      sources.push({ path: entry.name, directory: true, entry });
      continue;
    }
    const file = item.getAsFile();
    if (file) sources.push(plain(file));
  }
  if (sources.length > 0) return sources;
  return Array.from(dataTransfer?.files ?? [], plain);
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

function readFile(entry: FileSystemFileEntry): Promise<File | undefined> {
  return new Promise((resolve) => {
    entry.file(resolve, () => resolve(undefined));
  });
}

/** One batch of a directory's entries; a browser returns at most 100 at a time, then none. */
function readBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[] | undefined> {
  return new Promise((resolve) => {
    reader.readEntries(resolve, () => resolve(undefined));
  });
}

/** Reads one folder depth first. Resolves `false` once `visit` has asked for no more. */
async function walkDirectory(
  directory: FileSystemDirectoryEntry,
  path: string,
  visit: (result: ReadResult) => boolean,
): Promise<boolean> {
  const reader = directory.createReader();
  for (;;) {
    const entries = await readBatch(reader);
    if (entries === undefined) return visit({ path });
    if (entries.length === 0) return true;
    for (const entry of entries) {
      const entryPath = `${path}/${entry.name}`;
      let proceed: boolean;
      if (isDirectoryEntry(entry)) {
        proceed = await walkDirectory(entry, entryPath, visit);
      } else {
        const file = isFileEntry(entry) ? await readFile(entry) : undefined;
        proceed = visit(file ? { path: entryPath, file } : { path: entryPath });
      }
      if (!proceed) return false;
    }
  }
}

/**
 * Hands every file in `sources` to `visit`, one at a time and in order. Nothing more is read once
 * `visit` returns `false`.
 */
export async function walkDroppedSources(
  sources: readonly DroppedSource[],
  visit: (result: ReadResult) => boolean,
): Promise<void> {
  for (const source of sources) {
    const proceed = source.directory
      ? await walkDirectory(source.entry, source.path, visit)
      : visit({ path: source.path, file: source.file });
    if (!proceed) return;
  }
}
