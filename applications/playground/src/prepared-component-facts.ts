import { existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { DiscoveredComponent } from './discover.ts';
import { PLAYGROUND_ROOT } from './playground-paths.ts';
import type { ComponentManifest, ObjectShape, ValueShape } from './types.ts';

const shape: z.ZodType<ValueShape | ObjectShape> = z.lazy(() =>
  z.union([
    z.object({ kind: z.enum(['string', 'number', 'boolean']) }),
    z.object({ kind: z.literal('enum'), options: z.array(z.string()) }),
    z.object({ kind: z.literal('opaque'), rawType: z.string() }),
    z.object({ kind: z.literal('array'), element: shape }),
    z.object({ fields: z.array(z.object({ name: z.string(), shape })), degenerate: z.boolean() }),
  ]),
);
const objectShape: z.ZodType<ObjectShape> = z.object({
  fields: z.array(z.object({ name: z.string(), shape })),
  degenerate: z.boolean(),
});
const manifestSchema = z
  .object({
    name: z.string(),
    kebabName: z.string(),
    file: z.string(),
    importPath: z.string(),
    props: z.array(
      z.object({
        name: z.string(),
        bindable: z.boolean(),
        optional: z.boolean(),
        description: z.string().optional(),
        defaultValue: z.unknown().optional(),
        control: z.union([
          z.object({ kind: z.enum(['text', 'number', 'boolean', 'snippet']) }),
          z.object({ kind: z.literal('select'), options: z.array(z.string()) }),
          z.object({ kind: z.literal('array'), element: shape, rawType: z.string() }),
          z.object({ kind: z.literal('object'), shape: objectShape, rawType: z.string() }),
          z.object({ kind: z.literal('unknown'), rawType: z.string() }),
        ]),
      }),
    ),
    isCompound: z.boolean().optional(),
  })
  .transform(({ isCompound, props, ...value }): ComponentManifest => ({
    ...value,
    props: props.map(({ description, ...prop }) => ({
      ...prop,
      ...(description === undefined ? {} : { description }),
    })),
    ...(isCompound === undefined ? {} : { isCompound }),
  }));
const factsSchema = z.record(z.string(), z.object({ playground: manifestSchema }));
const dependenciesSchema = z.record(z.string(), z.object({ dependencies: z.array(z.string()) }));

export type ComponentChange = {
  owners: Set<string>;
  examples: Map<string, Set<string>>;
  other: Set<string>;
  unknown: boolean;
};

/** Share file reads within one observation; callers validate each projection independently. */
export function createPreparedFactsReader() {
  const files = new Map<string, Promise<unknown>>();
  return (path: string): Promise<unknown> => {
    let pending = files.get(path);
    if (!pending) {
      pending = Bun.file(path).json();
      files.set(path, pending);
    }
    return pending;
  };
}

type PreparedFactsReader = ReturnType<typeof createPreparedFactsReader>;

/** JSON imports widen scalar values; preserve keys, kinds and array structure conservatively. */
export function jsonTypeSurface(value: unknown): string {
  function shapeOf(entry: unknown): unknown {
    if (entry === null) return 'null';
    if (Array.isArray(entry)) return ['array', entry.map(shapeOf)];
    if (typeof entry === 'object') {
      return [
        'object',
        Object.keys(entry)
          .toSorted()
          .map((key) => [key, shapeOf(Reflect.get(entry, key))]),
      ];
    }
    return typeof entry;
  }
  return JSON.stringify(shapeOf(value));
}

/** Unknown or changed JSON shapes retain their recorded reverse dependents. */
export function tokenTypeInputs(
  paths: ReadonlySet<string>,
  index: ReadonlyMap<string, ReadonlySet<string>>,
  previous: ReadonlyMap<string, string>,
  current: ReadonlyMap<string, string>,
): Set<string> {
  return new Set(
    [...paths].filter(
      (path) =>
        index.has(path) &&
        (!previous.has(path) || !current.has(path) || previous.get(path) !== current.get(path)),
    ),
  );
}

/** Variable generation reads CSS files directly inside a component's source directory. */
export function affectedVariableOwners(
  definitions: readonly DiscoveredComponent[],
  paths: ReadonlySet<string>,
): Set<string> {
  const directories = new Set([...paths].filter((path) => path.endsWith('.css')).map(dirname));
  return new Set(
    definitions
      .filter((definition) => directories.has(dirname(definition.filePath)))
      .map((definition) => definition.name),
  );
}

/** Build the reverse mapping from the private facts of the packages that own these definitions. */
export async function componentDependencyIndex(
  definitions: readonly DiscoveredComponent[],
  repositoryRoot: string,
  read = createPreparedFactsReader(),
): Promise<Map<string, Set<string>>> {
  const files = new Map<string, Promise<z.infer<typeof dependenciesSchema>>>();
  const index = new Map<string, Set<string>>();
  const observations = await Promise.all(
    definitions.map(async (definition) => {
      const path = join(ownerDirectory(definition.filePath), '.metadata', 'component-facts.json');
      let pending = files.get(path);
      if (!pending) {
        pending = read(path).then((value) => dependenciesSchema.parse(value));
        files.set(path, pending);
      }
      return { definition, path, facts: await pending };
    }),
  );
  for (const { definition, path, facts } of observations) {
    const dependencies = Object.hasOwn(facts, definition.name)
      ? facts[definition.name]?.dependencies
      : undefined;
    if (!dependencies) throw new Error(`Missing dependencies for ${definition.name} in ${path}`);
    for (const dependency of dependencies) {
      const source = resolve(repositoryRoot, dependency);
      const owners = index.get(source) ?? new Set<string>();
      owners.add(definition.name);
      index.set(source, owners);
    }
  }
  return index;
}

const playgroundSource = join(PLAYGROUND_ROOT, 'src') + sep;

/** Classify a batch without losing examples when a source edit arrives in the same window. */
export function classifyComponentChanges(
  paths: ReadonlySet<string>,
  unknown: boolean,
  index: ReadonlyMap<string, ReadonlySet<string>>,
  exampleRoots: readonly string[],
): ComponentChange {
  const result: ComponentChange = {
    owners: new Set(),
    examples: new Map(),
    other: new Set(),
    unknown,
  };
  for (const path of paths) {
    let example = false;
    let exampleHelper = false;
    for (const root of exampleRoots) {
      const parts = relative(root, path).split(sep);
      if (parts.length >= 3 && parts[0] !== '..' && parts[1] === 'examples') exampleHelper = true;
      if (
        parts.length === 3 &&
        parts[0] !== '..' &&
        parts[1] === 'examples' &&
        parts[2]?.endsWith('.example.svelte')
      ) {
        const scenarios = result.examples.get(parts[0]!) ?? new Set<string>();
        scenarios.add(parts[2].slice(0, -'.example.svelte'.length));
        result.examples.set(parts[0]!, scenarios);
        example = true;
        break;
      }
    }
    if (example) continue;
    const name = basename(path);
    const transientSibling =
      !existsSync(path) &&
      [...paths].some((other) => {
        if (other === path || dirname(other) !== dirname(path)) return false;
        const target = basename(other);
        return (
          name.startsWith(`${target}.`) ||
          name === `${target}~` ||
          name.startsWith(`.${target}.`) ||
          (name.startsWith('.tmp-') && index.has(other))
        );
      });
    if (transientSibling && !index.has(path)) {
      result.other.add(path);
      continue;
    }
    if (
      /\.(?:css|md)$/.test(path) ||
      path.endsWith('.meta.json') ||
      path.endsWith('/package.json')
    ) {
      result.other.add(path);
      continue;
    }
    const owners = index.get(path);
    if (owners) for (const owner of owners) result.owners.add(owner);
    // The playground consumes component facts. Its own files still rebuild the document,
    // but only a recorded dependency can make one an input to component analysis.
    else if (exampleHelper || path.startsWith(playgroundSource)) result.other.add(path);
    else result.unknown = true;
  }
  return result;
}

function ownerDirectory(filePath: string): string {
  let directory = dirname(resolve(filePath));
  while (!existsSync(join(directory, 'package.json'))) {
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`No package owns ${filePath}`);
    directory = parent;
  }
  return directory;
}

/** Read each owning package once, and reject missing or malformed prepared records. */
export async function readPreparedComponentFacts(
  definitions: readonly DiscoveredComponent[],
  read: PreparedFactsReader = createPreparedFactsReader(),
): Promise<ComponentManifest[]> {
  const files = new Map<string, Promise<z.infer<typeof factsSchema>>>();
  return Promise.all(
    definitions.map(async (definition) => {
      const path = join(ownerDirectory(definition.filePath), '.metadata', 'component-facts.json');
      let pending = files.get(path);
      if (pending === undefined) {
        pending = read(path).then((value) => factsSchema.parse(value));
        files.set(path, pending);
      }
      const facts = await pending;
      const manifest = Object.hasOwn(facts, definition.name)
        ? facts[definition.name]?.playground
        : undefined;
      if (
        !manifest ||
        manifest.kebabName !== definition.name ||
        manifest.importPath !== definition.importPath
      ) {
        throw new Error(
          `Invalid or missing prepared component facts for ${definition.name} in ${path}`,
        );
      }
      return manifest;
    }),
  );
}
