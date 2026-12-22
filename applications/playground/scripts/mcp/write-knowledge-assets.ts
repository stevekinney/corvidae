/**
 * The build's half of the Cinder MCP server: for every component of every package it answers for,
 * write one JSON file with the component's props schema, variables, examples and constraints among
 * the static assets, where the Worker reads it (`knowledge-asset.ts`), and one file with each
 * package's published version. It reads each artifact through the package's published
 * `./<id>/schema`, `./<id>/variables`, `./<id>/examples` and `./<id>/constraints` exports, never by
 * a path inside the package. Each package's `./token-readers` says which tokens each component's
 * stylesheets read: a component's own list goes into its file as `tokensRead`, and the lists
 * inverted give each token in `tokens.json` its `readBy`.
 *
 * The build fails when two packages share a component id (the tools would name neither), and when
 * a manifest says a component has examples or constraints that its package does not export.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { TOKEN_REGISTRY } from '@lostgradient/cinder/tokens/registry';
import { CINDER_BASE, evaluateThemeProperties } from '@lostgradient/cinder/tokens/runtime';
import { buildGuidance } from '@lostgradient/component-tooling/scripts/generate-guidance.ts';
import { readDecisionsLedger } from '@lostgradient/component-tooling/scripts/lib/decisions-ledger.ts';

import {
  ComponentKnowledge,
  type KnowledgeComponent,
  type KnowledgeSource,
} from './component-knowledge.ts';
import {
  COMPONENT_SOURCES,
  componentKnowledge,
  DECISION_COMPONENTS,
} from './component-packages.ts';
import { decisionMappingProblems, decisionsLedgerSchema } from './decision-knowledge.ts';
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
   * through `@lostgradient/cinder`'s `./guidance` export; a test passes a changed copy.
   */
  readonly guidanceDocuments?: GuidanceDocuments;
};

const REPOSITORY_ROOT = join(import.meta.dir, '../../../..');
const CORE_ROOT = join(REPOSITORY_ROOT, 'components/core');

/** Read the ledger at build time, so a build after a save sees the saved decisions. */
export function readDecisionSource(repositoryRoot = REPOSITORY_ROOT) {
  return decisionsLedgerSchema.parse(readDecisionsLedger(repositoryRoot));
}

/** What `./guidance` holds: each authored document's text, and each archetype page by file name. */
const guidanceSourcesSchema = z.object({
  documents: z.object(
    Object.fromEntries(GUIDANCE_DOCUMENT_NAMES.map((name) => [name, z.string().min(1)])) as Record<
      GuidanceDocumentName,
      z.ZodString
    >,
  ),
  archetypes: z
    .record(z.string(), z.string().min(1))
    .refine((pages) => Object.keys(pages).length > 0, 'holds no page archetype'),
});

/** Project a fresh snapshot directly from the authored guidance sources. */
async function readGuidanceSources(
  packageRoot = CORE_ROOT,
): Promise<z.infer<typeof guidanceSourcesSchema>> {
  try {
    return guidanceSourcesSchema.parse(buildGuidance(packageRoot));
  } catch (error) {
    throw new Error(
      `Cannot read the authored Cinder guidance: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

/** The authored guidance documents, by name. */
export async function readGuidanceDocuments(packageRoot?: string): Promise<GuidanceDocuments> {
  const { documents } = await readGuidanceSources(packageRoot);
  return documents;
}

/** The page archetype pages, by file name, so a page Cinder adds is read with no list here. */
export async function readArchetypeSources(packageRoot?: string): Promise<ArchetypeSources> {
  const { archetypes } = await readGuidanceSources(packageRoot);
  return archetypes;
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

/** What a package's `./token-readers` holds: the tokens each component's stylesheets read. */
const tokenReadersSchema = z.object({ components: z.record(z.string(), z.array(z.string())) });
type TokenReaders = z.infer<typeof tokenReadersSchema>['components'];

/** A package's token readers, read through its published `./token-readers` export. */
async function readTokenReaders(packageName: string): Promise<TokenReaders> {
  const specifier = `${packageName}/token-readers`;
  try {
    const text = await readFile(fileURLToPath(import.meta.resolve(specifier)), 'utf8');
    return tokenReadersSchema.parse(JSON.parse(text)).components;
  } catch (error) {
    throw new Error(
      `Cannot read ${specifier}, which the tokens each component reads are projected from (\`bunx turbo run metadata --filter=${packageName}\` writes it): ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

/**
 * The components that read each token, by custom property, sorted by id. Two packages never share
 * a component id (the knowledge set refuses it), so a component is listed once.
 */
function invertTokenReaders(
  readers: ReadonlyMap<string, TokenReaders>,
): ReadonlyMap<string, readonly string[]> {
  const readBy = new Map<string, string[]>();
  for (const components of readers.values()) {
    for (const [id, tokens] of Object.entries(components)) {
      for (const token of tokens) readBy.set(token, [...(readBy.get(token) ?? []), id]);
    }
  }
  for (const [token, ids] of readBy) readBy.set(token, ids.toSorted());
  return readBy;
}

async function assetOf(
  component: KnowledgeComponent,
  tokensRead: readonly string[],
): Promise<KnowledgeAsset> {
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
    tokensRead,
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
  // The settled decisions are bundled into the Worker, not written here, but the build refuses a
  // ledger and a mapping that disagree, so the Worker is never deployed with a decision that
  // reaches no component or a row that reaches nothing.
  if (options.sources === undefined) {
    const problems = decisionMappingProblems(
      readDecisionSource(),
      DECISION_COMPONENTS,
      new Set(knowledge.components.map((component) => component.id)),
    );
    if (problems.length > 0) {
      throw new Error(
        `The settled decisions and their components disagree:\n${problems.join('\n')}`,
      );
    }
  }
  // What each component's stylesheets read, from its package's published `./token-readers`. A
  // component the file does not list fails the build, so a stale file cannot pass as no reads.
  const readers = new Map(
    await Promise.all(
      [...new Set(knowledge.components.map((component) => component.package))].map(
        async (name) => [name, await readTokenReaders(name)] as const,
      ),
    ),
  );
  const written: string[] = [];
  for (const component of knowledge.components) {
    const tokensRead = readers.get(component.package)?.[component.id];
    if (tokensRead === undefined) {
      throw new Error(
        `${component.package}/token-readers lists no ${component.id}: run \`bunx turbo run metadata --filter=${component.package}\` and build again.`,
      );
    }
    const urlPath = knowledgeAssetPath(component.package, component.id);
    await writeJson(outputDirectory, urlPath, await assetOf(component, tokensRead));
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
  const guidanceSources = await readGuidanceSources();
  const guidance = projectGuidance(
    options.guidanceDocuments ?? guidanceSources.documents,
    knowledge,
    guidanceSources.archetypes,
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
  await writeJson(
    outputDirectory,
    TOKENS_PATH,
    projectTokens(readRegistry().entries, light, dark, invertTokenReaders(readers)),
  );
  written.push(TOKENS_PATH);
  return written;
}
