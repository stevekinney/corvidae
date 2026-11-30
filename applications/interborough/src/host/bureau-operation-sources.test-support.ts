/**
 * What the Bureau's operation sources say about each operation they define, read from the source
 * text, because the registry the Bureau exports (`BureauResourceInventoryEntry`) names each served
 * operation and its workspace class but not whether it writes. The scope gate's classification
 * test uses it to find every operation that may write.
 */
import { join } from 'node:path';

/** One operation a Bureau source defines. */
export interface BureauOperationSource {
  readonly name: string;
  /** The operation's `destructive` annotation: whether it changes something. */
  readonly destructive: boolean;
  /** The repository-relative path of the file that defines it. */
  readonly file: string;
}

const OPERATION_FILE = /-operations?\.ts$/u;

/**
 * Every operation the Bureau's `src` tree defines with `defineOperation`. A definition with no
 * readable name or `destructive` annotation throws, so a change to how operations are written
 * fails loudly here instead of dropping an operation from the inventory.
 */
export async function readBureauOperationSources(
  repositoryRoot: string,
): Promise<BureauOperationSource[]> {
  const source = join(repositoryRoot, 'packages/bureau/src');
  const found: BureauOperationSource[] = [];
  for await (const path of new Bun.Glob('**/*.ts').scan({ cwd: source })) {
    if (!OPERATION_FILE.test(path) || path.endsWith('.test.ts')) continue;
    const text = await Bun.file(join(source, path)).text();
    const file = `packages/bureau/src/${path}`;
    for (const segment of text.split(/\bdefineOperation\s*[<(]/u).slice(1)) {
      const name = /name:\s*'(bureau\.[\w.]+)'/u.exec(segment)?.[1];
      const destructive = /destructive:\s*(true|false)/u.exec(segment)?.[1];
      // A call whose name is computed (`defineGuardedWrite(name, ...)`, the tool operations) cannot
      // be read here: `withServedOperations` adds each such name from the served method list.
      if (name === undefined) continue;
      if (destructive === undefined)
        throw new Error(`${file}: ${name} has no readable destructive flag.`);
      found.push({ name, destructive: destructive === 'true', file });
    }
  }
  return found.toSorted((a, b) => a.name.localeCompare(b.name));
}

/** The golden OpenRPC document of the methods the local Bureau serves. */
const SERVED_METHODS = 'packages/bureau/src/http/__fixtures__/wire-golden/local.openrpc.json';

/** The `bureau.*` methods the Bureau serves, read from its golden OpenRPC document. */
export async function readServedBureauMethods(repositoryRoot: string): Promise<string[]> {
  const document: unknown = await Bun.file(join(repositoryRoot, SERVED_METHODS)).json();
  const methods =
    typeof document === 'object' && document !== null
      ? (document as { methods?: unknown }).methods
      : undefined;
  if (!Array.isArray(methods) || methods.length === 0)
    throw new Error(`${SERVED_METHODS} lists no methods.`);
  return methods
    .map((method: { name?: unknown }) => method?.name)
    .filter((name): name is string => typeof name === 'string' && name.startsWith('bureau.'))
    .toSorted();
}

/**
 * `sources` plus every served method no source literal named, each with no destructive flag, so the
 * name rule decides: only a read segment reads. This closes the gap in the literal reader: an operation
 * defined through a helper with a computed name is still classified, and a new one fails the
 * classification test until it has a scope or an exemption.
 */
export function withServedOperations(
  sources: readonly BureauOperationSource[],
  served: readonly string[],
): BureauOperationSource[] {
  const known = new Set(sources.map(({ name }) => name));
  return [
    ...sources,
    ...served
      .filter((name) => !known.has(name))
      .map((name) => ({ name, destructive: false, file: SERVED_METHODS })),
  ].toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * The last name segments of operations that only read. The `destructive` annotation is not a write
 * flag (`bureau.hooks.create` carries `destructive: false`), so an operation is read-only only when
 * its last segment is one of these, and any other is treated as a write until a scope or an
 * exemption classifies it.
 */
const READ_SEGMENTS: ReadonlySet<string> = new Set([
  'get',
  'list',
  'query',
  'search',
  'catalog',
  'models',
  'history',
  'revisions',
  'references',
  'status',
  'schema',
  'events',
]);

/** Whether an operation may change something: it is destructive, or its name is not a read. */
export const mayWrite = ({ name, destructive }: BureauOperationSource): boolean =>
  destructive || !READ_SEGMENTS.has(name.slice(name.lastIndexOf('.') + 1));

/**
 * The operations that may write and that neither `scopes` nor `exemptions` classifies. Pure.
 */
export function unclassifiedMutations(
  operations: readonly BureauOperationSource[],
  scopes: ReadonlyMap<string, unknown>,
  exemptions: ReadonlyMap<string, unknown>,
): string[] {
  return operations
    .filter(
      (operation) =>
        mayWrite(operation) && !scopes.has(operation.name) && !exemptions.has(operation.name),
    )
    .map(({ name }) => name);
}
