/**
 * Stand-ins for the directory entries of a drop (`webkitGetAsEntry`), which happy-dom has none of.
 * A folder's reader answers in batches, as a browser's does, and then with an empty batch.
 */

/** A folder's children by name. `UNREADABLE` is a file that fails to read. */
export type FakeFolder = { readonly [name: string]: File | FakeFolder | typeof UNREADABLE };

/** A file whose `file()` call fails. */
export const UNREADABLE: unique symbol = Symbol('unreadable');

export type FakeDropOptions = {
  /** How many entries one `readEntries` call answers with. A browser answers with at most 100. */
  batchSize?: number;
  /** Told the path of every file read and every batch asked for. */
  onRead?: (path: string) => void;
  /** Every read waits for this, so a test can act while one is in flight. */
  gate?: Promise<void>;
};

function fakeEntry(
  name: string,
  path: string,
  node: File | FakeFolder | typeof UNREADABLE,
  options: FakeDropOptions,
): FileSystemEntry {
  const { batchSize = 100, onRead, gate = Promise.resolve() } = options;
  if (node instanceof File || node === UNREADABLE) {
    return {
      name,
      isFile: true,
      isDirectory: false,
      file(resolve: (file: File) => void, reject: (error: DOMException) => void) {
        onRead?.(path);
        void gate.then(() =>
          node instanceof File ? resolve(node) : reject(new DOMException('gone', 'NotFoundError')),
        );
      },
    } as unknown as FileSystemEntry;
  }
  const children = Object.entries(node).map(([childName, child]) =>
    fakeEntry(childName, `${path}/${childName}`, child, options),
  );
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader() {
      let offset = 0;
      return {
        readEntries(resolve: (entries: FileSystemEntry[]) => void) {
          onRead?.(`${path}/`);
          const batch = children.slice(offset, offset + batchSize);
          offset += batch.length;
          void gate.then(() => resolve(batch));
        },
      };
    },
  } as unknown as FileSystemEntry;
}

/**
 * The `dataTransfer` of a drop carrying `dropped`, one top-level item per key: a `File` is a loose
 * file, anything else a folder. As in a browser, `files` lists a folder as an empty, typeless file.
 */
export function fakeDataTransfer(dropped: FakeFolder, options: FakeDropOptions = {}): DataTransfer {
  const entries = Object.entries(dropped);
  const asFile = (name: string, node: unknown) =>
    node instanceof File ? node : new File([], name);
  return {
    types: ['Files'],
    dropEffect: 'none',
    files: entries.map(([name, node]) => asFile(name, node)),
    items: entries.map(([name, node]) => ({
      kind: 'file',
      getAsFile: () => asFile(name, node),
      webkitGetAsEntry: () => fakeEntry(name, name, node, options),
    })),
  } as unknown as DataTransfer;
}

/** A `drop` event carrying `dataTransfer`. */
export function fakeDropEvent(dataTransfer: DataTransfer): DragEvent {
  const event = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, 'dataTransfer', { configurable: true, value: dataTransfer });
  return event;
}
