import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import type { DiscoveredComponent } from './discover.ts';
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
const manifestSchema: z.ZodType<ComponentManifest> = z.object({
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
});
const factsSchema = z.record(z.string(), z.object({ playground: manifestSchema }));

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
): Promise<ComponentManifest[]> {
  const files = new Map<string, Promise<z.infer<typeof factsSchema>>>();
  return Promise.all(
    definitions.map(async (definition) => {
      const path = join(ownerDirectory(definition.filePath), '.metadata', 'component-facts.json');
      let pending = files.get(path);
      if (pending === undefined) {
        pending = Bun.file(path)
          .json()
          .then((value: unknown) => factsSchema.parse(value));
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
