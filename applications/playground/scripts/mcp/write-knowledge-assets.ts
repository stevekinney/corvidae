/**
 * The build's half of the Cinder MCP server: for every component of every package it answers for,
 * write one JSON file with the component's props schema, variables, examples and constraints among
 * the static assets, where the Worker reads it (`knowledge-asset.ts`). It reads each package
 * through its published `./manifest` export, and each artifact the manifest names from the
 * package's own directory.
 */

import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { COMPONENT_SOURCES } from './component-packages.ts';
import {
  knowledgeAssetPath,
  knowledgeAssetSchema,
  type KnowledgeAsset,
} from './knowledge-asset.ts';

const artifactManifestSchema = z.object({
  components: z.array(
    z.object({
      id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/u),
      artifacts: z.object({
        schema: z.string(),
        variables: z.string(),
        examples: z.string().optional(),
        constraints: z.string().optional(),
      }),
    }),
  ),
});

type Artifacts = z.infer<typeof artifactManifestSchema>['components'][number]['artifacts'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function expectRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${what} is not an object`);
  return value;
}

/** A relative `$schema` points at a file in this repository: a path no reader needs. */
function withoutLocalSchema(document: Record<string, unknown>): Record<string, unknown> {
  const { $schema, ...rest } = document;
  return typeof $schema === 'string' && URL.canParse($schema) ? document : rest;
}

async function readArtifact(packageRoot: string, artifactPath: string): Promise<unknown> {
  const root = await realpath(packageRoot);
  const file = await realpath(join(root, artifactPath));
  const inside = relative(root, file);
  if (isAbsolute(artifactPath) || inside.startsWith('..') || isAbsolute(inside)) {
    throw new Error(`${artifactPath} is outside its package`);
  }
  return JSON.parse(await readFile(file, 'utf8'));
}

async function assetOf(
  packageRoot: string,
  artifacts: Artifacts,
  id: string,
): Promise<KnowledgeAsset> {
  const read = async (path: string, what: string) =>
    expectRecord(await readArtifact(packageRoot, path), `${id} ${what}`);
  const constraints =
    artifacts.constraints === undefined
      ? undefined
      : withoutLocalSchema(await read(artifacts.constraints, 'constraints'));
  const examplesDocument =
    artifacts.examples === undefined ? undefined : await read(artifacts.examples, 'examples');
  return knowledgeAssetSchema.parse({
    props: withoutLocalSchema(await read(artifacts.schema, 'schema')),
    variables: await readArtifact(packageRoot, artifacts.variables),
    ...(examplesDocument === undefined ? {} : { examples: examplesDocument['examples'] }),
    ...(constraints === undefined ? {} : { constraints: omitComponent(constraints) }),
  });
}

function omitComponent(constraints: Record<string, unknown>): Record<string, unknown> {
  const { component: _component, ...rest } = constraints;
  return rest;
}

/**
 * Write every component's detail under `outputDirectory`, at the path `knowledgeAssetPath` names.
 * Returns the URL paths it wrote.
 */
export async function writeKnowledgeAssets(outputDirectory: string): Promise<string[]> {
  const written: string[] = [];
  for (const source of COMPONENT_SOURCES) {
    const manifestPath = fileURLToPath(import.meta.resolve(`${source.name}/manifest`));
    const manifest = artifactManifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    const packageRoot = dirname(dirname(manifestPath));
    for (const { id, artifacts } of manifest.components) {
      const urlPath = knowledgeAssetPath(source.name, id);
      const target = join(outputDirectory, urlPath);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, JSON.stringify(await assetOf(packageRoot, artifacts, id)));
      written.push(urlPath);
    }
  }
  return written;
}
