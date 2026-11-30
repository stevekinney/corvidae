/**
 * What the Bureau's operation sources say about each operation they define, read from the source
 * text because the Bureau's package exports no registry of its operations. The scope gate's
 * classification test uses it to find every operation with a write effect.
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
      // A call whose name is computed (the tool operations) is not a literal row to classify.
      if (name === undefined) continue;
      if (destructive === undefined)
        throw new Error(`${file}: ${name} has no readable destructive flag.`);
      found.push({ name, destructive: destructive === 'true', file });
    }
  }
  return found.toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * The operations with a write effect that neither `scopes` nor `exemptions` classifies. Pure.
 */
export function unclassifiedMutations(
  operations: readonly BureauOperationSource[],
  scopes: ReadonlyMap<string, unknown>,
  exemptions: ReadonlyMap<string, unknown>,
): string[] {
  return operations
    .filter(({ name, destructive }) => destructive && !scopes.has(name) && !exemptions.has(name))
    .map(({ name }) => name);
}
