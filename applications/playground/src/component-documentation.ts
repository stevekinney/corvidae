import { dirname, join, relative, resolve, sep } from 'node:path';

import { initializeHighlighter, renderMarkdown } from '@lostgradient/markdown';

import { isA11yMetadata, isAvoidWhenArray } from './component-documentation-guards.ts';
import { isJsonValue } from './component-documentation-reference.ts';
import type {
  A11yMetadata,
  AvoidWhenEntry,
  ComponentDocumentationPayload,
  DocumentationComponentSummary,
  DocumentationReadme,
  JsonValue,
} from './component-documentation-types.ts';
import {
  CINDER_COMPONENT_SOURCE,
  componentSources,
  type ComponentSource,
} from './component-sources.ts';
import { discoverComponents } from './discover.ts';
import {
  addReadmeHeadingAnchors,
  readmeAnchorId,
  rewriteReadmeFragmentLinks,
} from './readme-anchors.ts';
import { wrapReadmeTables } from './readme-tables.ts';
import { repositorySourceHref, rewriteRelativeRenderedMarkdownLinks } from './repository-links.ts';
import type { ComponentManifest } from './types.ts';

type PackageComponentEntry = {
  name: string;
  id: string;
  import: string;
  exportName: string;
  category: string;
  status: string;
  purpose: string;
  tags: string[];
  useWhen: string[];
  avoidWhen: AvoidWhenEntry[];
  related: string[];
  hasConstraints: boolean;
  hasExamples: boolean;
  artifacts: {
    schema: string;
    variables: string;
    examples?: string;
    constraints?: string;
  };
  a11y?: A11yMetadata;
};

type PackageManifest = {
  package: { version: string };
  components: PackageComponentEntry[];
  categories: Record<string, { label: string; description: string }>;
  statusLevels: Record<string, string>;
};

/**
 * The on-disk shape of `components.json`, before this module replaces its
 * `package.version`.
 *
 * Corvidae workspaces are not independently versioned npm packages, so a
 * `components.json` either carries no version (Cinder's) or a stale copy of one
 * (Chat's and Editor's). `RawPackageManifest` is the shape the file actually
 * has; `PackageManifest` (above) is what every OTHER reader in this module
 * gets, with `loadPackageManifestForDocumentation` responsible for replacing
 * whatever the file says with the workspace sentinel.
 */
type RawPackageManifest = Omit<PackageManifest, 'package'> & {
  package: { version?: string };
};

type DocumentationArtifactName = 'schema' | 'variables' | 'constraints' | 'examples';

export class ComponentDocumentationError extends Error {
  constructor(
    readonly code:
      | 'unknown-component'
      | 'malformed-components-manifest'
      | 'missing-required-artifact'
      | 'invalid-json-artifact',
    message: string,
  ) {
    super(message);
    this.name = 'ComponentDocumentationError';
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isArtifactSpecifiers(value: unknown): value is PackageComponentEntry['artifacts'] {
  if (!isObject(value)) return false;
  const examples = value['examples'];
  const constraints = value['constraints'];
  return (
    typeof value['schema'] === 'string' &&
    typeof value['variables'] === 'string' &&
    (examples === undefined || typeof examples === 'string') &&
    (constraints === undefined || typeof constraints === 'string')
  );
}

function isPackageComponentEntry(value: unknown): value is PackageComponentEntry {
  if (!isObject(value)) return false;
  return (
    typeof value['name'] === 'string' &&
    typeof value['id'] === 'string' &&
    typeof value['import'] === 'string' &&
    typeof value['exportName'] === 'string' &&
    typeof value['category'] === 'string' &&
    typeof value['status'] === 'string' &&
    typeof value['purpose'] === 'string' &&
    isStringArray(value['tags']) &&
    isStringArray(value['useWhen']) &&
    isAvoidWhenArray(value['avoidWhen']) &&
    isStringArray(value['related']) &&
    typeof value['hasConstraints'] === 'boolean' &&
    typeof value['hasExamples'] === 'boolean' &&
    isArtifactSpecifiers(value['artifacts']) &&
    (value['a11y'] === undefined || isA11yMetadata(value['a11y']))
  );
}

function isCategoryMap(value: unknown): value is PackageManifest['categories'] {
  if (!isObject(value)) return false;
  return Object.values(value).every(
    (entry) =>
      isObject(entry) &&
      typeof entry['label'] === 'string' &&
      typeof entry['description'] === 'string',
  );
}

function isStatusMap(value: unknown): value is PackageManifest['statusLevels'] {
  return isObject(value) && Object.values(value).every((entry) => typeof entry === 'string');
}

function isRawPackageMetadata(value: unknown): value is RawPackageManifest['package'] {
  return (
    isObject(value) && (value['version'] === undefined || typeof value['version'] === 'string')
  );
}

function isRawPackageManifest(value: unknown): value is RawPackageManifest {
  if (!isObject(value)) return false;
  const components = value['components'];
  return (
    isRawPackageMetadata(value['package']) &&
    Array.isArray(components) &&
    components.every(isPackageComponentEntry) &&
    isCategoryMap(value['categories']) &&
    isStatusMap(value['statusLevels'])
  );
}

/**
 * The version the documentation displays. Workspaces carry no version of their own, so every
 * package shows the `workspace` sentinel the generated token runtime also uses.
 */
const DOCUMENTED_VERSION = 'workspace';

export async function loadPackageManifestForDocumentation(
  componentSource: ComponentSource = CINDER_COMPONENT_SOURCE,
  override?: unknown,
): Promise<PackageManifest> {
  const raw: unknown = override ?? (await Bun.file(componentSource.manifestPath).json());
  if (!isRawPackageManifest(raw)) {
    throw new ComponentDocumentationError(
      'malformed-components-manifest',
      `${componentSource.manifestPath} does not match the documentation manifest shape`,
    );
  }
  return { ...raw, package: { version: DOCUMENTED_VERSION } };
}

async function readRequiredText(path: string, label: string): Promise<string> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    throw new ComponentDocumentationError(
      'missing-required-artifact',
      `${label} is required but was not found at ${path}`,
    );
  }
  return await file.text();
}

async function parseJsonArtifact(path: string, label: string): Promise<JsonValue> {
  let raw: unknown;
  try {
    raw = await Bun.file(path).json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ComponentDocumentationError(
      'invalid-json-artifact',
      `${label} at ${path} could not be parsed as JSON: ${detail}`,
    );
  }

  if (!isJsonValue(raw)) {
    throw new ComponentDocumentationError(
      'invalid-json-artifact',
      `${label} at ${path} did not parse as JSON-compatible data`,
    );
  }

  return raw;
}

async function readRequiredJson(path: string, label: string): Promise<JsonValue> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    throw new ComponentDocumentationError(
      'missing-required-artifact',
      `${label} is required but was not found at ${path}`,
    );
  }
  return await parseJsonArtifact(path, label);
}

async function readOptionalJson(path: string, label: string): Promise<JsonValue | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  return await parseJsonArtifact(path, label);
}

function artifactPath(
  componentSource: ComponentSource,
  componentName: string,
  artifactName: DocumentationArtifactName,
): string {
  // Constraints are authored beside the component; the schema, variables and examples copy are
  // the package's `metadata` task output, in `.metadata/<id>/` beside its manifest.
  if (artifactName === 'constraints') {
    return join(
      componentSource.componentDirectory(componentName),
      `${componentName}.constraints.json`,
    );
  }
  return join(dirname(componentSource.manifestPath), componentName, `${artifactName}.json`);
}

function readmePath(componentSource: ComponentSource, componentName: string): string {
  return join(componentSource.componentDirectory(componentName), 'README.md');
}

const generatedRegionPattern =
  /^<!-- generated:(props|authoring|variables|subcomponents):start -->\n?([\s\S]*?)^<!-- generated:\1:end -->\n?/gm;
const inlineCodeSpanPattern = /(`+[^`\n]*?`+)/g;
const htmlLikeTagPattern =
  /<\/?[A-Za-z][A-Za-z0-9.-]*(?:\s+[A-Za-z_:][A-Za-z0-9_:.-]*(?:=(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/g;

function escapeHtmlToken(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeGeneratedTagReferences(value: string): string {
  return value.replace(htmlLikeTagPattern, (tag) => escapeHtmlToken(tag));
}

function escapeGeneratedRegionMarkdown(value: string): string {
  return value
    .split(inlineCodeSpanPattern)
    .map((segment, index) => (index % 2 === 1 ? segment : escapeGeneratedTagReferences(segment)))
    .join('');
}

function normalizeReadmeMarkdownForRendering(markdown: string): string {
  return markdown.replace(generatedRegionPattern, (_match, _regionName: string, content: string) =>
    escapeGeneratedRegionMarkdown(content),
  );
}

// A generated reference section in the README: its `##`/`###` heading plus the
// generated region that follows it. The docs page presents this data in its own
// dedicated sections (Props table, etc.), so rendering it again inside the
// Overview prose would duplicate it. Matches the heading line through the end of
// the `<!-- generated:…:end -->` marker (and any blank line after).
const generatedSectionWithHeadingPattern =
  /^#{2,3} [^\n]*\n+<!-- generated:(props|authoring|variables|subcomponents):start -->[\s\S]*?<!-- generated:\1:end -->\n*/gm;

// The leading top-level `# <Name>` heading duplicates the hero title on the page,
// so it is dropped from the Overview render.
const leadingTitlePattern = /^#\s+[^\n]*\n+/;

// The component scaffold keeps this marker in the README so repository checks
// can require a sibling accessibility review record. It is contributor-only
// metadata, not public documentation, and raw HTML comments are intentionally
// rejected by the Markdown sanitizer.
const requiredAccessibilityRecordPattern = /^<!-- generated:a11y-record:required -->\n*/m;

/**
 * Trim the README markdown for the page's **Overview** section: drop the leading
 * `# <Name>` title (the hero already shows it) and the generated reference
 * sections (`## Props` table, `## CSS Variables`, `## Subcomponents`) whose data
 * the page renders in its own dedicated sections. The hand-written prose
 * (Usage, comparisons, etc.) is what remains.
 */
function trimReadmeForOverview(markdown: string): string {
  return markdown
    .replace(leadingTitlePattern, '')
    .replace(requiredAccessibilityRecordPattern, '')
    .replace(generatedSectionWithHeadingPattern, '');
}

function componentReadmeSourceHref(
  componentSource: ComponentSource,
  componentName: string,
  href: string,
): string {
  return repositorySourceHref(componentSource.sourceDirectory(componentName), href);
}

/**
 * The slug of the documented component whose README `path` points at, or
 * `undefined` when it points anywhere else. READMEs are authored for this
 * repository's layout, so a link is resolved against the directory that holds
 * the linking README and then matched against every configured component root:
 * a Chat README reaches a Cinder README as a sibling package, not as a sibling
 * component directory.
 */
function linkedComponentReadmeSlug(
  componentSource: ComponentSource,
  componentName: string,
  path: string,
  componentIds: ReadonlySet<string>,
): string | undefined {
  const target = resolve(componentSource.componentDirectory(componentName), path);
  for (const source of componentSources()) {
    for (const root of source.componentRoots()) {
      const withinRoot = relative(root, target).replaceAll(sep, '/');
      const match = withinRoot.match(/^([a-z0-9][a-z0-9-]*)\/README\.md$/);
      if (match?.[1] !== undefined && componentIds.has(match[1])) return match[1];
    }
  }
  return undefined;
}

function componentReadmeHref(
  componentSource: ComponentSource,
  componentName: string,
  href: string,
  componentIds: ReadonlySet<string>,
): { href: string; attributes: string } {
  const [path = '', fragment = ''] = href.split('#', 2);
  const linkedSlug = linkedComponentReadmeSlug(componentSource, componentName, path, componentIds);
  if (linkedSlug !== undefined) {
    // `/page/<name>` is the one documentation route. This used to emit
    // `/c/<name>`, which now 301s here — correct, but a needless redirect on
    // every cross-reference between component READMEs.
    //
    // The fragment names a heading of the linked README (`README.md#usage`), which the page
    // renders with a README-namespaced id (see `readme-anchors.ts`), so it is kept in that form:
    // dropping it landed the reader at the top of the page instead of at the section.
    const target = fragment === '' ? '' : `#${readmeAnchorId(fragment)}`;
    return { href: `/page/${linkedSlug}${target}`, attributes: ' target="_top"' };
  }
  return {
    href: componentReadmeSourceHref(componentSource, componentName, href),
    attributes: ' target="_blank" rel="noopener noreferrer"',
  };
}

export function rewriteComponentReadmeLinks(
  html: string,
  componentName: string,
  componentIds: ReadonlySet<string>,
  componentSource: ComponentSource = CINDER_COMPONENT_SOURCE,
): string {
  return rewriteRelativeRenderedMarkdownLinks(html, (href) =>
    componentReadmeHref(componentSource, componentName, href, componentIds),
  );
}

export function renderReadmeDocumentation(rawMarkdown: string): DocumentationReadme {
  const trimmed = trimReadmeForOverview(rawMarkdown);
  const rendered = renderMarkdown(normalizeReadmeMarkdownForRendering(trimmed));
  return {
    rawMarkdown: rendered.rawMarkdown,
    // The renderer emits headings without ids, so the fragments READMEs link with (`#usage`) named
    // nothing on the page; see `readme-anchors.ts`.
    html: wrapReadmeTables(rewriteReadmeFragmentLinks(addReadmeHeadingAnchors(rendered.html))),
    codeBlocks: rendered.codeBlocks,
    hadUnsafeContent: rendered.hadUnsafeContent,
  };
}

function toComponentSummary(
  entry: PackageComponentEntry,
  packageManifest: PackageManifest,
): DocumentationComponentSummary {
  const category = packageManifest.categories[entry.category];
  const statusDescription = packageManifest.statusLevels[entry.status];
  return {
    id: entry.id,
    name: entry.name,
    importSpecifier: entry.import,
    exportName: entry.exportName,
    category: entry.category,
    categoryLabel: category?.label ?? entry.category,
    categoryDescription: category?.description ?? '',
    status: entry.status,
    statusDescription: statusDescription ?? '',
    purpose: entry.purpose,
    tags: entry.tags,
    useWhen: entry.useWhen,
    avoidWhen: entry.avoidWhen,
    related: entry.related,
    hasConstraints: entry.hasConstraints,
    hasExamples: entry.hasExamples,
    artifacts: entry.artifacts,
    // Library-level version (no per-component version exists). The spec card
    // renders it; it is the version that ships this component.
    packageVersion: packageManifest.package.version,
    ...(entry.a11y !== undefined ? { a11y: entry.a11y } : {}),
  };
}

/**
 * Build the playground's canonical documentation payload for one component.
 *
 * The package manifest and generated sidecars stay the source of truth; this
 * helper only assembles them into the reader-facing shape consumed by the
 * playground route and component page.
 */
export async function buildComponentDocumentation(
  componentName: string,
  propsManifest: ComponentManifest,
  packageManifestOverride?: PackageManifest,
  componentSource: ComponentSource = CINDER_COMPONENT_SOURCE,
  liveArtifacts?: {
    schema?: JsonValue | undefined;
    variables?: JsonValue | undefined;
    examples?: JsonValue | undefined;
  },
): Promise<ComponentDocumentationPayload> {
  const packageManifest =
    packageManifestOverride ?? (await loadPackageManifestForDocumentation(componentSource));
  const preparedEntry = packageManifest.components.find(
    (component) => component.id === componentName,
  );
  if (preparedEntry === undefined) {
    throw new ComponentDocumentationError(
      'unknown-component',
      `Component "${componentName}" is not listed in ${componentSource.manifestPath}`,
    );
  }
  const entry =
    liveArtifacts?.examples === undefined
      ? preparedEntry
      : (() => {
          const { examples: _examples, ...artifacts } = preparedEntry.artifacts;
          return {
            ...preparedEntry,
            hasExamples: liveArtifacts.examples !== null,
            artifacts:
              liveArtifacts.examples === null
                ? artifacts
                : {
                    ...artifacts,
                    examples:
                      preparedEntry.artifacts.examples ??
                      preparedEntry.artifacts.schema.replace(/schema\.json$/, 'examples.json'),
                  },
          };
        })();

  const readmeMarkdownPromise = readRequiredText(
    readmePath(componentSource, componentName),
    `${componentName} README.md`,
  );
  const schemaPromise =
    liveArtifacts?.schema !== undefined
      ? Promise.resolve(liveArtifacts.schema)
      : readRequiredJson(
          artifactPath(componentSource, componentName, 'schema'),
          `${componentName} schema`,
        );
  const variablesPromise =
    liveArtifacts?.variables !== undefined
      ? Promise.resolve(liveArtifacts.variables)
      : readRequiredJson(
          artifactPath(componentSource, componentName, 'variables'),
          `${componentName} variables`,
        );
  const constraintsPromise = entry.hasConstraints
    ? readRequiredJson(
        artifactPath(componentSource, componentName, 'constraints'),
        `${componentName} constraints`,
      )
    : readOptionalJson(
        artifactPath(componentSource, componentName, 'constraints'),
        `${componentName} constraints`,
      );
  const examplesPromise =
    liveArtifacts?.examples !== undefined
      ? Promise.resolve(liveArtifacts.examples)
      : entry.hasExamples
        ? readRequiredJson(
            artifactPath(componentSource, componentName, 'examples'),
            `${componentName} examples`,
          )
        : readOptionalJson(
            artifactPath(componentSource, componentName, 'examples'),
            `${componentName} examples`,
          );

  const [readmeMarkdown, schema, variables, constraints, examples] = await Promise.all([
    readmeMarkdownPromise,
    schemaPromise,
    variablesPromise,
    constraintsPromise,
    examplesPromise,
    initializeHighlighter(),
  ]);
  // README relationships can cross package boundaries (for example Chat's
  // composer popover links to Cinder's CommandMenu). Route every component
  // known to the shared playground internally; only true file links should
  // fall through to a repository URL.
  const componentIds = new Set(await discoverComponents());
  const readme = renderReadmeDocumentation(readmeMarkdown);
  readme.html = rewriteComponentReadmeLinks(
    readme.html,
    componentName,
    componentIds,
    componentSource,
  );
  const manifestEntry: JsonValue = {
    name: entry.name,
    id: entry.id,
    import: entry.import,
    exportName: entry.exportName,
    category: entry.category,
    status: entry.status,
    purpose: entry.purpose,
    tags: entry.tags,
    useWhen: entry.useWhen,
    avoidWhen: entry.avoidWhen,
    related: entry.related,
    hasConstraints: entry.hasConstraints,
    hasExamples: entry.hasExamples,
    artifacts: entry.artifacts,
    ...(entry.a11y !== undefined ? { a11y: entry.a11y } : {}),
  };

  return {
    component: toComponentSummary(entry, packageManifest),
    readme,
    propsManifest,
    schema,
    variables,
    constraints,
    examples,
    rawArtifacts: {
      manifestEntry,
      schema,
      variables,
      constraints,
      examples,
    },
  };
}
