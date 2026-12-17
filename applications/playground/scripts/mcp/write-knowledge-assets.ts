/**
 * The build's half of the Cinder MCP server: for every component of every package it answers for,
 * write one JSON file with the component's props schema, variables, examples and constraints among
 * the static assets, where the Worker reads it (`knowledge-asset.ts`), and one file with each
 * package's published version. It reads each artifact through the package's published
 * `./<id>/schema`, `./<id>/variables`, `./<id>/examples` and `./<id>/constraints` exports, never by
 * a path inside the package.
 *
 * The build fails when two packages share a component id (the tools would name neither), and when
 * a manifest says a component has examples or constraints that its package does not export.
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOKEN_REGISTRY } from '@lostgradient/cinder/tokens/registry';
import { CINDER_BASE, evaluateThemeProperties } from '@lostgradient/cinder/tokens/runtime';

import {
  ComponentKnowledge,
  type KnowledgeComponent,
  type KnowledgeSource,
} from './component-knowledge.ts';
import { COMPONENT_SOURCES, componentKnowledge } from './component-packages.ts';
import {
  GUIDANCE_INDEX_PATH,
  guidanceIndexSchema,
  guidanceTopicPath,
  guidanceTopicSchema,
  TOKENS_PATH,
} from './guidance-asset.ts';
import {
  GUIDANCE_DOCUMENT_NAMES,
  projectGuidance,
  type ArchetypeSources,
  type GuidanceDocumentName,
  type GuidanceDocuments,
} from './guidance-projection.ts';
import {
  constraintsSchema,
  exampleSchema,
  KNOWLEDGE_PACKAGES_PATH,
  knowledgeAssetPath,
  knowledgeAssetSchema,
  knowledgePackagesSchema,
  type KnowledgeAsset,
} from './knowledge-asset.ts';
import { latestPublishedVersion, type PublishedVersionLookup } from './latest-published-version.ts';
import { projectTokens, registrySchema, type ThemeValues } from './token-projection.ts';

export type WriteKnowledgeAssetsOptions = {
  /** Where each package's published version comes from. Defaults to the npm registry. */
  readonly publishedVersion?: PublishedVersionLookup | undefined;
  /** The packages to write. Defaults to the four the server answers for; a test passes its own. */
  readonly sources?: readonly KnowledgeSource[];
  /**
   * The text of the authored guidance documents. Defaults to the documents themselves, read
   * through `@lostgradient/cinder`'s `./guidance/*` exports; a test passes a changed copy.
   */
  readonly guidanceDocuments?: GuidanceDocuments;
};

/** The core export that names each authored guidance document. */
function guidanceSpecifier(name: GuidanceDocumentName): string {
  return `@lostgradient/cinder/guidance/${name}`;
}

/** The authored guidance documents, each read through its package export. */
export async function readGuidanceDocuments(): Promise<GuidanceDocuments> {
  const entries = await Promise.all(
    GUIDANCE_DOCUMENT_NAMES.map(async (name) => {
      const specifier = guidanceSpecifier(name);
      try {
        return [name, await readFile(fileURLToPath(import.meta.resolve(specifier)), 'utf8')];
      } catch (error) {
        throw new Error(
          `Cannot read ${specifier}, which the guidance topics are projected from: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }
    }),
  );
  return Object.fromEntries(entries) as GuidanceDocuments;
}

/**
 * The page archetype pages, by file name, through the `./guidance/archetypes/*` export. The
 * directory is found through the stylesheet every page shares, so a page added there is read
 * without a list here to update.
 */
export async function readArchetypeSources(): Promise<ArchetypeSources> {
  const specifier = '@lostgradient/cinder/guidance/archetypes/archetype.css';
  try {
    const directory = dirname(fileURLToPath(import.meta.resolve(specifier)));
    const members = await readdir(directory);
    const files = members.filter((file) => file.endsWith('.html')).toSorted();
    return Object.fromEntries(
      await Promise.all(
        files.map(async (file) => [file, await readFile(join(directory, file), 'utf8')] as const),
      ),
    );
  } catch (error) {
    throw new Error(
      `Cannot read the page archetypes through ${specifier}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

/** The light and dark theme's resolved custom properties, from the evaluated shipped corpus. */
async function readThemeValues(): Promise<{ light: ThemeValues; dark: ThemeValues }> {
  const evaluation = evaluateThemeProperties({
    revision: 1,
    resolver: CINDER_BASE.resolver,
    documents: CINDER_BASE.documents,
  });
  if (!evaluation.ok) {
    throw new Error(
      `The shipped token corpus does not evaluate: ${JSON.stringify(evaluation.diagnostics)}`,
    );
  }
  const valuesOf = (theme: string): ThemeValues => {
    const context = evaluation.contexts.find(
      (candidate) => candidate.theme === theme && candidate.motion === 'default',
    );
    const values = context === undefined ? undefined : evaluation.properties[context.id];
    if (values === undefined) throw new Error(`The token corpus has no ${theme} theme.`);
    return values;
  };
  return { light: valuesOf('light'), dark: valuesOf('dark') };
}

function readRegistry(): ReturnType<typeof registrySchema.parse> {
  try {
    return registrySchema.parse(TOKEN_REGISTRY);
  } catch (error) {
    throw new Error(
      `@lostgradient/cinder/tokens/registry is not the registry find_tokens is projected from: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

type ArtifactKind = 'schema' | 'variables' | 'examples' | 'constraints';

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

/** One artifact of a component, read through its package's published export. */
async function readArtifact(component: KnowledgeComponent, kind: ArtifactKind): Promise<unknown> {
  const specifier = `${component.package}/${component.id}/${kind}`;
  try {
    return JSON.parse(await readFile(fileURLToPath(import.meta.resolve(specifier)), 'utf8'));
  } catch (error) {
    throw new Error(
      `Cannot read ${specifier}, which ${component.id}'s manifest entry promises: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

async function assetOf(component: KnowledgeComponent): Promise<KnowledgeAsset> {
  const what = `${component.package} ${component.id}`;
  const props = withoutLocalSchema(
    expectRecord(await readArtifact(component, 'schema'), `${what} schema`),
  );
  const variables = await readArtifact(component, 'variables');
  const examplesDocument = component.hasExamples
    ? expectRecord(await readArtifact(component, 'examples'), `${what} examples`)
    : undefined;
  const constraintsDocument = component.hasConstraints
    ? expectRecord(await readArtifact(component, 'constraints'), `${what} constraints`)
    : undefined;
  // What the tools publish of an example, and of the rules: the document's own `$schema` and
  // `component` say where the file lives and which component it is, which the result already says.
  const examples = (
    Array.isArray(examplesDocument?.['examples']) ? examplesDocument['examples'] : []
  ).map((example: unknown) => {
    const { id, title, description, code } = expectRecord(example, `${what} example`);
    return exampleSchema.parse({ id, title, description, code });
  });
  const constraints =
    constraintsDocument === undefined
      ? undefined
      : constraintsSchema.parse(
          (({ component: _component, ...rest }) => rest)(withoutLocalSchema(constraintsDocument)),
        );
  return knowledgeAssetSchema.parse({
    props,
    variables,
    ...(examplesDocument === undefined ? {} : { examples }),
    ...(constraints === undefined ? {} : { constraints }),
  });
}

async function writeJson(outputDirectory: string, urlPath: string, value: unknown): Promise<void> {
  const target = join(outputDirectory, urlPath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(value));
}

/**
 * Write every component's detail under `outputDirectory`, at the path `knowledgeAssetPath` names,
 * the packages' versions at `KNOWLEDGE_PACKAGES_PATH`, the guidance topics under
 * `guidance/` and every token at `TOKENS_PATH`. Returns the URL paths it wrote.
 */
export async function writeKnowledgeAssets(
  outputDirectory: string,
  options: WriteKnowledgeAssetsOptions = {},
): Promise<string[]> {
  const lookup = options.publishedVersion ?? ((name: string) => latestPublishedVersion(name));
  const sources = options.sources ?? COMPONENT_SOURCES;
  // Building the knowledge set refuses a component id that two packages share, so the build fails
  // before it writes anything.
  const knowledge =
    options.sources === undefined ? componentKnowledge() : new ComponentKnowledge(sources);
  const written: string[] = [];
  for (const component of knowledge.components) {
    const urlPath = knowledgeAssetPath(component.package, component.id);
    await writeJson(outputDirectory, urlPath, await assetOf(component));
    written.push(urlPath);
  }
  const packages = await Promise.all(
    sources.map(async ({ name }) => ({
      name,
      publishedVersion: await lookup(name),
    })),
  );
  await writeJson(
    outputDirectory,
    KNOWLEDGE_PACKAGES_PATH,
    knowledgePackagesSchema.parse({ packages }),
  );
  written.push(KNOWLEDGE_PACKAGES_PATH);

  // The guidance is projected from the authored documents and the tokens from the corpus, so the
  // served text is never written in the server.
  const guidance = projectGuidance(
    options.guidanceDocuments ?? (await readGuidanceDocuments()),
    knowledge,
    await readArchetypeSources(),
  );
  await writeJson(
    outputDirectory,
    GUIDANCE_INDEX_PATH,
    guidanceIndexSchema.parse({ topics: guidance.index }),
  );
  written.push(GUIDANCE_INDEX_PATH);
  for (const topic of guidance.topics) {
    const urlPath = guidanceTopicPath(topic.topic);
    await writeJson(outputDirectory, urlPath, guidanceTopicSchema.parse(topic));
    written.push(urlPath);
  }
  const { light, dark } = await readThemeValues();
  await writeJson(outputDirectory, TOKENS_PATH, projectTokens(readRegistry().entries, light, dark));
  written.push(TOKENS_PATH);
  return written;
}
