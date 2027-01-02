import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  cinderExampleRoots,
  familyPackageRoots,
} from '@lostgradient/component-tooling/scripts/lib/component-families.ts';

import { resolveSafePath } from './traversal-guard.ts';

/**
 * Resolve a workspace package's root directory from its package name. Each
 * component package's `exports` map is the single key `"."` pointing at
 * `./src/index.ts`, so the root is two directories above the resolved barrel.
 * Resolving by name keeps the playground independent of where the repository
 * lays its packages out.
 */
function workspacePackageRoot(name: string): string {
  return dirname(dirname(fileURLToPath(import.meta.resolve(name))));
}

/**
 * The Cinder components the documentation chrome renders itself, or mounts from its command
 * palette, on a page whatever it documents. Their styles are bundled once into the shared
 * documentation stylesheet. A component the chrome never renders (Input, Popover and the colour
 * pickers) is absent: a page documents or demonstrates it through its examples, and
 * `documentationExampleStylesheetUrls` links that page's sidecar, so no other page pays for it.
 */
export const DOCUMENTATION_CINDER_COMPONENTS = [
  'accordion',
  'alert',
  'badge',
  'button',
  'callout',
  'code-block',
  'collapsible',
  'command-item',
  'command-palette',
  'copy-button',
  'form-field',
  'input',
  'kbd',
  'link',
  'segmented-control',
  'select',
  'status-dot',
  'table',
  'toggle',
  'tooltip',
] as const;

/** The landing and Markdown pages': the same sidebar, the landing's specimens, code samples. */
export const LANDING_CINDER_COMPONENTS = [
  'alert',
  'button',
  'code-block',
  'command-item',
  'command-palette',
  'copy-button',
  'form-field',
  'kbd',
  'link',
  'segmented-control',
  'select',
  'slider',
  'toggle',
  'tooltip',
] as const;

/** Every Chat component the playground documents, in sorted order. */
export const CHAT_COMPONENT_NAMES: readonly string[] = [
  'chat',
  'chat-composer-popover',
  'chat-conversation-header',
  'chat-conversation-list',
  'chat-navigation-rail',
  'chat-sub-session',
];

/** Every Editor component the playground documents, in sorted order. */
export const EDITOR_COMPONENT_NAMES: readonly string[] = [
  'diff-review',
  'diff-review-comments',
  'diff-viewer',
  'markdown-editor',
  'markdown-field',
  'review-editor',
];

/**
 * One published component package represented in the shared playground.
 *
 * Keeping package topology here prevents discovery, documentation, bundling,
 * styles, and browser-test manifests from each growing their own package-name
 * special cases as domain packages are extracted from Cinder.
 */
/** Every Terminal component the playground documents, in sorted order. */
export const TERMINAL_COMPONENT_NAMES: readonly string[] = ['terminal'];

export type ComponentSource = {
  id: string;
  packageName: string;
  packageRoot: string;
  componentsRoot: string;
  manifestPath: string;
  /**
   * Every directory that holds this source's component directories: `componentsRoot`, and for
   * Cinder the `src/components` of each current family dependency.
   */
  componentRoots(): readonly string[];
  /**
   * Every directory that holds this source's `<component>/examples/` folders: `componentsRoot`
   * for a package that keeps its examples beside its components, and for Cinder the examples
   * workspace's `src/components`.
   */
  exampleRoots(): readonly string[];
  /** The absolute directory of one component, wherever its package keeps it. */
  componentDirectory(componentName: string): string;
  /**
   * The file `relative` (`<component>/<file>`) names under the root that holds it, for the route
   * that serves a package's component stylesheets. A file no root holds resolves to the first
   * root, so the caller's existence check reports it missing; an unsafe path is `null`.
   */
  componentFile(relative: string): string | null;
  /** The component's directory relative to the repository root, which a source link names. */
  sourceDirectory(componentName: string): string;
  componentNames: readonly string[] | null;
  importPath(componentName: string): string;
  componentStylesheetUrl(componentName: string): string | null;
};

const cinderPackageRoot = workspacePackageRoot('@lostgradient/cinder');
const chatPackageRoot = workspacePackageRoot('@lostgradient/chat');
const editorPackageRoot = workspacePackageRoot('@lostgradient/editor');
const terminalPackageRoot = workspacePackageRoot('@lostgradient/terminal');
/** `relative` under whichever of `roots` holds it; see `ComponentSource.componentFile`. */
function fileInRoots(roots: readonly string[], relativePath: string): string | null {
  const candidates = roots.map((root) => resolveSafePath(root, relativePath));
  if (candidates.includes(null)) return null;
  return candidates.find((path) => path !== null && existsSync(path)) ?? candidates[0] ?? null;
}

/** The directory of a component of a package that keeps every component in its own root. */
function ownRootLocations(
  packageRoot: string,
  componentsRoot: string,
): Pick<
  ComponentSource,
  'componentRoots' | 'exampleRoots' | 'componentDirectory' | 'componentFile' | 'sourceDirectory'
> {
  return {
    componentRoots: () => [componentsRoot],
    exampleRoots: () => [componentsRoot],
    componentFile: (relativePath) => fileInRoots([componentsRoot], relativePath),
    componentDirectory: (componentName) => join(componentsRoot, componentName),
    sourceDirectory: (componentName) =>
      relative(dirname(dirname(packageRoot)), join(componentsRoot, componentName))
        .split(sep)
        .join('/'),
  };
}

/**
 * Cinder's source locates existing components through the manifest and discovers family roots
 * from core's current dependencies, including families added since metadata was prepared.
 *
 * @public
 */
export function createCinderComponentSource(
  packageRoot: string,
  manifestPath: string = join(packageRoot, '.metadata', 'components.json'),
): ComponentSource {
  const componentsRoot = join(packageRoot, 'src', 'components');
  const repositoryRoot = dirname(dirname(packageRoot));
  const source: ComponentSource = {
    id: 'cinder',
    packageName: '@lostgradient/cinder',
    packageRoot,
    componentsRoot,
    manifestPath,
    componentRoots() {
      const roots = new Set<string>([
        componentsRoot,
        ...familyPackageRoots(packageRoot).map((root) => join(root, 'src', 'components')),
      ]);
      // Core holds no `src/components` once every family has moved out; a root that is not on
      // disk holds no component, and a caller that reads or watches each root would fail on it.
      return [...roots].filter((root) => existsSync(root));
    },
    exampleRoots: () => cinderExampleRoots(packageRoot),
    componentFile: (relativePath) => fileInRoots(source.componentRoots(), relativePath),
    componentDirectory(componentName) {
      const known = manifestSourceDirectories(source).get(componentName);
      if (known !== undefined && existsSync(join(repositoryRoot, known)))
        return join(repositoryRoot, known);
      return (
        source
          .componentRoots()
          .map((root) => join(root, componentName))
          .find(existsSync) ?? join(componentsRoot, componentName)
      );
    },
    sourceDirectory(componentName) {
      return relative(repositoryRoot, source.componentDirectory(componentName))
        .split(sep)
        .join('/');
    },
    // The Cinder set is discovered from its large, evolving source tree.
    componentNames: null,
    // Every component imports from the package root, the one entry point the
    // package's `exports` map declares.
    importPath: () => '@lostgradient/cinder',
    // Cinder's full component cascade is already loaded from /styles/all.css.
    componentStylesheetUrl: () => null,
  };
  return source;
}

export const CINDER_COMPONENT_SOURCE: ComponentSource =
  createCinderComponentSource(cinderPackageRoot);

const CINDER_ROOT_BARREL_IMPORT = /import\s*\{([^}]+)\}\s*from\s*['"]@lostgradient\/cinder['"]/gu;
const RELATIVE_IMPLEMENTATION_IMPORT = /from\s+['"](\.{1,2}\/[^'"]+\.(?:svelte|ts))['"]/gu;
/** A family workspace's component module, by package: `@lostgradient/<family>/components/<path>`. */
const FAMILY_IMPLEMENTATION_IMPORT =
  /from\s+['"]@lostgradient\/([\w-]+)\/components\/([^'"]+\.(?:svelte|ts))['"]/gu;
/** A relative stylesheet imported for its side effect: `import './prosemirror.css';`. */
const SIDE_EFFECT_STYLESHEET_IMPORT = /^[ \t]*import\s+['"](\.{1,2}\/[^'"]+\.css)['"]/gmu;

/** A stylesheet a Cinder component imports by package: `@lostgradient/<family>/components/<path>`. */
const FAMILY_STYLESHEET_IMPORT =
  /^[ \t]*import\s+['"]@lostgradient\/([\w-]+)\/components\/([^'"]+\.css)['"]/gmu;

type ManifestComponent = { id?: unknown; exportName?: unknown; sourceDirectory?: unknown };
type ComponentManifestFile = { components?: unknown };

/** What a package manifest says about its components, by component id. */
type ManifestTables = {
  exportNames: ReadonlyMap<string, string>;
  sourceDirectories: ReadonlyMap<string, string>;
};

/**
 * Read a package manifest's `id` to `exportName` and `id` to `sourceDirectory` tables, skipping
 * malformed entries. An entry with no `sourceDirectory` (a hand-written test manifest) is left out
 * of that table.
 */
function readManifestTables(manifestPath: string): ManifestTables {
  if (!existsSync(manifestPath)) {
    // The package's `metadata` task writes its manifest; a task that runs the playground through
    // Turborepo depends on it, and a direct `bun` run has to make it first.
    throw new Error(
      `${manifestPath} does not exist: run \`bunx turbo run metadata\` from the repository root first.`,
    );
  }
  return tablesFromManifest(
    JSON.parse(readFileSync(manifestPath, 'utf8')) as ComponentManifestFile,
  );
}

function tablesFromManifest(manifest: ComponentManifestFile): ManifestTables {
  const exportNames = new Map<string, string>();
  const sourceDirectories = new Map<string, string>();
  if (!Array.isArray(manifest.components)) return { exportNames, sourceDirectories };
  for (const component of manifest.components as ManifestComponent[]) {
    if (typeof component.id !== 'string' || typeof component.exportName !== 'string') continue;
    exportNames.set(component.id, component.exportName);
    if (typeof component.sourceDirectory === 'string')
      sourceDirectories.set(component.id, component.sourceDirectory);
  }
  return { exportNames, sourceDirectories };
}

const manifestTablesByPath = new Map<string, ManifestTables>();
const liveManifestTablesByPath = new Map<string, ManifestTables>();
let cinderComponentNameByExport: ReadonlyMap<string, string> | undefined;
let cinderNamesSource: ComponentSource | undefined;

function manifestTables(source: ComponentSource): ManifestTables {
  const live = liveManifestTablesByPath.get(source.manifestPath);
  if (live) return live;
  let tables = manifestTablesByPath.get(source.manifestPath);
  if (tables === undefined) {
    tables = readManifestTables(source.manifestPath);
    manifestTablesByPath.set(source.manifestPath, tables);
  }
  return tables;
}

export function setComponentManifestOverride(
  source: ComponentSource,
  manifest?: ComponentManifestFile,
): void {
  if (manifest === undefined) liveManifestTablesByPath.delete(source.manifestPath);
  else liveManifestTablesByPath.set(source.manifestPath, tablesFromManifest(manifest));
  resetComponentExportNames();
}

function exportNamesByComponentId(source: ComponentSource): ReadonlyMap<string, string> {
  return manifestTables(source).exportNames;
}

function manifestSourceDirectories(source: ComponentSource): ReadonlyMap<string, string> {
  return manifestTables(source).sourceDirectories;
}

/**
 * Forget every package manifest read so far, so the next lookup reads the
 * current `components.json`. The dev server calls this when a watched file
 * changes: a component added or an export renamed after startup must reach the
 * next page bundle without a restart.
 */
export function resetComponentExportNames(): void {
  manifestTablesByPath.clear();
  cinderComponentNameByExport = undefined;
  cinderNamesSource = undefined;
}

/** Cinder's component ids keyed by the name its package root exports them under. */
function cinderComponentNamesByExport(): ReadonlyMap<string, string> {
  const cinderSource = activeCinderSource();
  if (cinderNamesSource !== cinderSource) cinderComponentNameByExport = undefined;
  cinderNamesSource = cinderSource;
  cinderComponentNameByExport ??= new Map(
    [...exportNamesByComponentId(cinderSource)].map(([componentName, exportName]) => [
      exportName,
      componentName,
    ]),
  );
  return cinderComponentNameByExport;
}

/**
 * The export name a component's package root exposes it under, read from the
 * package's own manifest rather than derived from the component id.
 */
export function componentExportNameFor(source: ComponentSource, componentName: string): string {
  const exportName = exportNamesByComponentId(source).get(componentName);
  if (exportName === undefined) {
    throw new Error(`[playground] ${componentName} has no exportName in ${source.manifestPath}`);
  }
  return exportName;
}

/**
 * The directory holding a component's `*.example.svelte` files: `<component>/examples/` under the
 * source's example root that has it (Cinder's sit in the examples workspace, which depends on core
 * and every family, so an example edit reaches no component package), or beside the component in
 * the package that owns it; with neither, under the first example root.
 */
export function exampleDirectory(source: ComponentSource, componentName: string): string {
  const directories = [
    ...source.exampleRoots().map((root) => join(root, componentName, 'examples')),
    join(source.componentDirectory(componentName), 'examples'),
  ];
  return directories.find((directory) => existsSync(directory)) ?? directories[0]!;
}

/** The absolute path of one example file, keyed the way the playground names it. */
export function examplePath(
  source: ComponentSource,
  componentName: string,
  scenario: string,
): string {
  return join(exampleDirectory(source, componentName), `${scenario}.example.svelte`);
}

/**
 * The stylesheets a Cinder source file imports, as `<component>/<file>.css` below the root that
 * holds each one: the component's own, and those of components whose classes or parts it borrows.
 */
function importedCinderStylesheets(roots: readonly string[], implementationPath: string): string[] {
  if (!existsSync(implementationPath)) return [];
  const source = readFileSync(implementationPath, 'utf8');
  const relativeImports = [...source.matchAll(SIDE_EFFECT_STYLESHEET_IMPORT)].map((match) =>
    resolve(dirname(implementationPath), match[1]!),
  );
  const familyImports = [...source.matchAll(FAMILY_STYLESHEET_IMPORT)].flatMap((match) =>
    roots
      .filter((root) => basename(dirname(dirname(resolve(root)))) === match[1])
      .map((root) => join(resolve(root), match[2]!)),
  );
  return [...relativeImports, ...familyImports].flatMap((path) => {
    const within = pathWithinAnyRoot(roots, path);
    return within === undefined || !existsSync(path) ? [] : [within.split(sep).join('/')];
  });
}

/** Every stylesheet one Cinder component brings with it: its own, and those its file imports. */
function cinderComponentStylesheets(
  cinderSource: ComponentSource,
  componentName: string,
): string[] {
  const own = join(cinderSource.componentDirectory(componentName), `${componentName}.css`);
  return [
    ...importedCinderStylesheets(
      cinderSource.componentRoots(),
      join(cinderSource.componentDirectory(componentName), `${componentName}.svelte`),
    ),
    ...(existsSync(own) ? [`${componentName}/${componentName}.css`] : []),
  ];
}

const cascadeOrderPath = join(cinderPackageRoot, 'src', 'styles', 'components-css-order.json');

/**
 * `stylesheets` once each, in the order Cinder's own `components.css` loads them. A component's
 * rules override those of the components it builds on, so linking them alphabetically would let
 * `button.css` win over `approval-card.css`.
 */
function inCascadeOrder(stylesheets: Iterable<string>): string[] {
  const order: string[] = JSON.parse(readFileSync(cascadeOrderPath, 'utf8'));
  const positions = new Map(
    order.map((path, index) => [path.replace(/^.*?components\//u, ''), index] as const),
  );
  const position = (path: string) => positions.get(path) ?? order.length;
  return [...new Set(stylesheets)].toSorted(
    (left, right) => position(left) - position(right) || (left < right ? -1 : 1),
  );
}

/** The stylesheets of `componentNames`, in cascade order, for a stylesheet bundled from a list. */
export function cinderStylesheetsOf(componentNames: readonly string[]): string[] {
  return inCascadeOrder(
    componentNames.flatMap((name) => cinderComponentStylesheets(CINDER_COMPONENT_SOURCE, name)),
  );
}

/** The page URLs of `stylesheets` that the shared documentation stylesheet does not hold. */
function cinderStylesheetUrls(stylesheets: Iterable<string>): string[] {
  const shared = new Set(cinderStylesheetsOf(DOCUMENTATION_CINDER_COMPONENTS));
  return inCascadeOrder(stylesheets)
    .filter((stylesheet) => !shared.has(stylesheet))
    .map((stylesheet) => `/components/${stylesheet}`);
}

function cinderComponentDependenciesFromSource(source: string, dependencies: Set<string>): void {
  for (const match of source.matchAll(CINDER_ROOT_BARREL_IMPORT)) {
    for (const importedName of match[1]!.split(',')) {
      const exportName = importedName
        .trim()
        .replace(/^type\s+/u, '')
        .split(/\s+as\s+/u)[0];
      if (exportName === undefined) continue;
      const componentName = cinderComponentNamesByExport().get(exportName);
      if (componentName !== undefined) dependencies.add(componentName);
    }
  }
}

function componentExportName(componentName: string): string {
  return componentName
    .split('-')
    .map((segment) => `${segment[0]?.toUpperCase() ?? ''}${segment.slice(1)}`)
    .join('');
}

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function extractedPackageComponentDependenciesFromSource(
  componentSource: ComponentSource,
  source: string,
  dependencies: Set<string>,
): void {
  if (componentSource.componentNames === null) return;

  for (const componentName of componentSource.componentNames) {
    const importPath = componentSource.importPath(componentName);
    const escapedImportPath = escapeRegularExpression(importPath);
    const namedImportPattern = new RegExp(
      `import\\s*\\{([^}]+)\\}\\s*from\\s*['"]${escapedImportPath}['"]`,
      'gu',
    );

    for (const match of source.matchAll(namedImportPattern)) {
      const importedNames = match[1]!.split(',').map(
        (importedName) =>
          importedName
            .trim()
            .replace(/^type\s+/u, '')
            .split(/\s+as\s+/u)[0],
      );
      if (importedNames.includes(componentExportName(componentName))) {
        dependencies.add(componentName);
      }
    }
  }
}

/** The path inside whichever root holds `path`, or `undefined` when none does. */
function pathWithinAnyRoot(roots: readonly string[], path: string): string | undefined {
  for (const root of roots) {
    const within = relative(resolve(root), path);
    if (within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within)) return within;
  }
  return undefined;
}

/**
 * Collect the Cinder components a component's implementation reaches through relative imports.
 * `componentRoots` are the roots a relative import may stay inside, and `recordsComponents` says
 * those are Cinder's, so each file reached names a component the page needs. `stylesheets` collects
 * the stylesheets those files import.
 */
function implementationDependencies(
  componentRoots: readonly string[],
  recordsComponents: boolean,
  implementationPath: string,
  dependencies: Set<string>,
  visitedPaths = new Set<string>(),
  stylesheets?: Set<string>,
): void {
  const resolvedPath = resolve(implementationPath);
  const pathWithinComponentsRoot = pathWithinAnyRoot(componentRoots, resolvedPath);
  if (pathWithinComponentsRoot === undefined || visitedPaths.has(resolvedPath)) return;
  visitedPaths.add(resolvedPath);
  if (recordsComponents) {
    const componentName = pathWithinComponentsRoot.split(sep)[0];
    if (componentName !== undefined && componentName !== '') dependencies.add(componentName);
  }
  if (!existsSync(resolvedPath)) return;

  const source = readFileSync(resolvedPath, 'utf8');
  if (stylesheets !== undefined) {
    for (const path of importedCinderStylesheets(componentRoots, resolvedPath))
      stylesheets.add(path);
  }
  cinderComponentDependenciesFromSource(source, dependencies);
  for (const match of source.matchAll(RELATIVE_IMPLEMENTATION_IMPORT)) {
    implementationDependencies(
      componentRoots,
      recordsComponents,
      resolve(dirname(resolvedPath), match[1]!),
      dependencies,
      visitedPaths,
      stylesheets,
    );
  }
  // A Cinder family imports a component another family holds by package
  // (`@lostgradient/form-field/components/form-field/form-field.svelte`, COR-2087).
  for (const match of source.matchAll(FAMILY_IMPLEMENTATION_IMPORT)) {
    const root = componentRoots.find(
      (candidate) => basename(dirname(dirname(resolve(candidate)))) === match[1],
    );
    if (root === undefined) continue;
    implementationDependencies(
      componentRoots,
      recordsComponents,
      join(root, match[2]!),
      dependencies,
      visitedPaths,
      stylesheets,
    );
  }
}

function includeCinderDependencies(
  cinderSource: ComponentSource,
  cinderDependencyNames: Set<string>,
): Set<string> {
  // The workbench or an example can import a Cinder component whose implementation composes more
  // primitives. Iterating the growing Set follows that complete graph instead
  // of stopping at the example's direct import (for example, ConfirmDialog →
  // Modal on Card's danger-zone examples).
  const visitedImplementationPaths = new Set<string>();
  const cinderRoots = cinderSource.componentRoots();
  const stylesheets = new Set<string>();
  for (const dependencyName of cinderDependencyNames) {
    implementationDependencies(
      cinderRoots,
      true,
      join(cinderSource.componentDirectory(dependencyName), `${dependencyName}.svelte`),
      cinderDependencyNames,
      visitedImplementationPaths,
      stylesheets,
    );
    for (const path of cinderComponentStylesheets(cinderSource, dependencyName))
      stylesheets.add(path);
  }
  return stylesheets;
}

/** Follow the editor's imports, including dialogs and composed controls. Its iframe has its own document. */
export function themeBuilderStylesheets(): string[] {
  const shell = join(import.meta.dirname, 'shell-app');
  const dependencies = new Set<string>();
  implementationDependencies([shell], false, join(shell, 'theme-workbench.svelte'), dependencies);
  return inCascadeOrder(includeCinderDependencies(CINDER_COMPONENT_SOURCE, dependencies));
}

/** What a package component's implementation graph brings onto its documentation page. */
type ImplementationGraphStyles = {
  /** Side-effect stylesheets that are not a component's own `<name>/<name>.css` sidecar. */
  stylesheetUrls: Set<string>;
  /** Every component whose own implementation file the graph reaches, for the sidecars they ship. */
  componentNames: Set<string>;
  /** Every Cinder component the graph imports from the package root, for the sidecars Cinder ships. */
  cinderComponentNames: Set<string>;
};

/**
 * Walk a package component's relative imports, as `implementationDependencies` does for
 * Cinder, and collect the styles the page needs beyond what its examples name:
 *
 * - the components whose implementation file the graph reaches (`diff-review.svelte`
 *   renders `DiffReviewComments`, so that component's sidecar belongs on the page even
 *   though no example imports it), and
 * - the Cinder components the graph imports (Chat's composer popover builds on Popover,
 *   EmptyState and Button, which no example names, so their sidecars never loaded and they
 *   rendered unstyled), and
 * - side-effect stylesheets that are not a component's own sidecar. The sidecar lookup
 *   finds a component's stylesheet by its `<name>/<name>.css` name, and the page bundle
 *   drops CSS that JavaScript imports instead of linking it, so a differently named one
 *   (the ProseMirror baseline `markdown-editor.svelte` imports, which every editor
 *   embedding it also needs) would otherwise never reach the page.
 */
function walkImplementationGraphStyles(
  componentSource: ComponentSource,
  implementationPath: string,
  graph: ImplementationGraphStyles,
  visitedPaths = new Set<string>(),
): void {
  const resolvedComponentsRoot = resolve(componentSource.componentsRoot);
  const resolvedPath = resolve(implementationPath);
  const isWithinComponentsRoot = (path: string): boolean => {
    const pathWithinRoot = relative(resolvedComponentsRoot, path);
    return (
      pathWithinRoot !== '..' &&
      !pathWithinRoot.startsWith(`..${sep}`) &&
      !isAbsolute(pathWithinRoot)
    );
  };
  if (!isWithinComponentsRoot(resolvedPath) || visitedPaths.has(resolvedPath)) return;
  visitedPaths.add(resolvedPath);
  if (!existsSync(resolvedPath)) return;

  // A component counts as reached when its own implementation file is, not when a helper
  // module in its directory is: an example that imports only Chat's helpers does not render
  // Chat, so it must not pick up `chat.css`.
  const [componentName, implementationFileName, ...deeperSegments] = relative(
    resolvedComponentsRoot,
    resolvedPath,
  ).split(sep);
  if (
    componentName !== undefined &&
    deeperSegments.length === 0 &&
    implementationFileName === `${componentName}.svelte`
  ) {
    graph.componentNames.add(componentName);
  }

  const source = readFileSync(resolvedPath, 'utf8');
  cinderComponentDependenciesFromSource(source, graph.cinderComponentNames);
  for (const match of source.matchAll(SIDE_EFFECT_STYLESHEET_IMPORT)) {
    const stylesheetPath = resolve(dirname(resolvedPath), match[1]!);
    if (!isWithinComponentsRoot(stylesheetPath) || !existsSync(stylesheetPath)) continue;
    const segments = relative(resolvedComponentsRoot, stylesheetPath).split(sep);
    const fileName = segments.at(-1);
    const directoryName = segments.at(-2);
    if (fileName === `${directoryName}.css`) continue;
    graph.stylesheetUrls.add(`/package-components/${componentSource.id}/${segments.join('/')}`);
  }
  for (const match of source.matchAll(RELATIVE_IMPLEMENTATION_IMPORT)) {
    walkImplementationGraphStyles(
      componentSource,
      resolve(dirname(resolvedPath), match[1]!),
      graph,
      visitedPaths,
    );
  }
}

/**
 * Return the stylesheet a documentation page needs in addition to the shared
 * documentation CSS. Cinder primitives rendered by the page itself are
 * already bundled into that shared asset; every other component retains its
 * own sidecar and compound-family imports.
 */
export function documentationComponentStylesheetUrl(
  componentSource: ComponentSource,
  componentName: string,
): string | null {
  if (componentSource.id === CINDER_COMPONENT_SOURCE.id) {
    const own = `${componentName}/${componentName}.css`;
    return existsSync(
      join(componentSource.componentDirectory(componentName), `${componentName}.css`),
    )
      ? (cinderStylesheetUrls([own])[0] ?? null)
      : null;
  }
  return componentSource.componentStylesheetUrl(componentName);
}

/**
 * Resolve styles for every component imported by a documented component's
 * examples. A page can compose an otherwise unrelated primitive (CheckboxGroup's
 * examples render Checkbox, for example), so its own sidecar alone is not
 * enough after removing the global stylesheet.
 */
export function documentationExampleStylesheetUrls(
  componentSource: ComponentSource,
  componentName: string,
  scenarios: readonly string[],
): string[] {
  const cinderDependencyNames = new Set<string>();
  // The Chat Playground uses a searchable picker outside the examples themselves.
  if (componentName === 'chat') cinderDependencyNames.add('combobox');
  const packageDependencyNames = new Set<string>([componentName]);
  for (const scenario of scenarios) {
    const source = readFileSync(examplePath(componentSource, componentName, scenario), 'utf8');
    cinderComponentDependenciesFromSource(source, cinderDependencyNames);
    extractedPackageComponentDependenciesFromSource(
      componentSource,
      source,
      packageDependencyNames,
    );
  }

  const isCinder = componentSource.id === CINDER_COMPONENT_SOURCE.id;
  // A Cinder page resolves through the source it was given, so a source built over another core
  // (a test's) finds its own components; every other package's page reads the shared Cinder one.
  const cinderSource = isCinder ? componentSource : activeCinderSource();
  if (isCinder) {
    cinderDependencyNames.add(componentName);
  }
  implementationDependencies(
    componentSource.componentRoots(),
    isCinder,
    join(componentSource.componentDirectory(componentName), `${componentName}.svelte`),
    cinderDependencyNames,
  );

  const implementationGraph: ImplementationGraphStyles = {
    stylesheetUrls: new Set<string>(),
    componentNames: new Set<string>(),
    cinderComponentNames: new Set<string>(),
  };
  if (!isCinder) {
    // From the documented component and from every package component its examples import: the
    // chat-composer-popover page renders Chat, whose own Cinder imports (EmptyState, Popover,
    // Button) belong on the page although neither the example nor the popover names them.
    for (const packageName of packageDependencyNames) {
      walkImplementationGraphStyles(
        componentSource,
        join(componentSource.componentsRoot, packageName, `${packageName}.svelte`),
        implementationGraph,
      );
    }
  }
  // The graph's own Cinder imports join the example's, so the closure below follows them too.
  for (const cinderName of implementationGraph.cinderComponentNames) {
    cinderDependencyNames.add(cinderName);
  }

  const cinderStylesheets = includeCinderDependencies(cinderSource, cinderDependencyNames);
  const packageStylesheetUrls =
    componentSource.id === CINDER_COMPONENT_SOURCE.id
      ? []
      : [...packageDependencyNames]
          .toSorted()
          .map((name) => componentSource.componentStylesheetUrl(name))
          .filter((stylesheetUrl): stylesheetUrl is string => stylesheetUrl !== null);

  const composedSidecarUrls = [...implementationGraph.componentNames]
    .toSorted()
    .map((name) => componentSource.componentStylesheetUrl(name))
    .filter((stylesheetUrl): stylesheetUrl is string => stylesheetUrl !== null);

  return [
    ...cinderStylesheetUrls(cinderStylesheets),
    ...packageStylesheetUrls,
    ...composedSidecarUrls,
    ...implementationGraph.stylesheetUrls,
  ].filter((stylesheetUrl, index, urls) => urls.indexOf(stylesheetUrl) === index);
}

/**
 * A package that keeps every component in its own `src/lib/components` and exports each from its
 * package root, the shape of Chat and Editor. `stylesheet` says how a component's sidecar route is
 * found: `always` for a package whose components all ship one, `when-present` for one that ships
 * it only where `<name>/<name>.css` exists on disk. A test builds one over a synthetic package.
 *
 * @public
 */
export function createPackageComponentSource(options: {
  id: string;
  packageName: string;
  packageRoot: string;
  componentNames: readonly string[];
  stylesheet: 'always' | 'when-present';
}): ComponentSource {
  const { id, packageName, packageRoot, componentNames, stylesheet } = options;
  const componentsRoot = join(packageRoot, 'src', 'lib', 'components');
  const names: ReadonlySet<string> = new Set(componentNames);
  return {
    id,
    packageName,
    packageRoot,
    componentsRoot,
    manifestPath: join(packageRoot, '.metadata', 'components.json'),
    ...ownRootLocations(packageRoot, componentsRoot),
    componentNames,
    importPath(componentName) {
      if (!names.has(componentName)) {
        throw new Error(
          `[playground] ${componentName} was discovered in ${packageName} but has no public import path`,
        );
      }
      return packageName;
    },
    componentStylesheetUrl: (componentName) =>
      stylesheet === 'always'
        ? `/package-components/${id}/${componentName}/${componentName}.css`
        : resolveSidecarStylesheetUrl(id, componentsRoot, componentName),
  };
}

export const CHAT_COMPONENT_SOURCE: ComponentSource = createPackageComponentSource({
  id: 'chat',
  packageName: '@lostgradient/chat',
  packageRoot: chatPackageRoot,
  componentNames: CHAT_COMPONENT_NAMES,
  stylesheet: 'always',
});

/**
 * Resolve a component's CSS-sidecar route from the component directory on
 * disk: a component ships a sidecar exactly when `<name>/<name>.css` exists.
 * `componentsRoot` is injected so this generalizes beyond the real tree; see
 * `component-sources.test.ts`.
 *
 * @public
 */
export function resolveSidecarStylesheetUrl(
  sourceId: string,
  componentsRoot: string,
  componentName: string,
): string | null {
  return existsSync(join(componentsRoot, componentName, `${componentName}.css`))
    ? `/package-components/${sourceId}/${componentName}/${componentName}.css`
    : null;
}

// Unlike Chat, Editor's components don't uniformly ship a standalone CSS sidecar: `markdown-editor`
// and `diff-viewer` style entirely through scoped `<style>` blocks compiled inline by Svelte. The
// component directory on disk says which have one, so this stays correct as Editor gains or drops
// sidecars.
export const EDITOR_COMPONENT_SOURCE: ComponentSource = createPackageComponentSource({
  id: 'editor',
  packageName: '@lostgradient/editor',
  packageRoot: editorPackageRoot,
  componentNames: EDITOR_COMPONENT_NAMES,
  stylesheet: 'when-present',
});

// The component ships `terminal/terminal.css` beside it, served through the package route.
export const TERMINAL_COMPONENT_SOURCE: ComponentSource = createPackageComponentSource({
  id: 'terminal',
  packageName: '@lostgradient/terminal',
  packageRoot: terminalPackageRoot,
  componentNames: TERMINAL_COMPONENT_NAMES,
  stylesheet: 'when-present',
});

/**
 * Ordered, canonical list of the real packages represented in the playground.
 *
 * @public
 */
export const COMPONENT_SOURCES: readonly ComponentSource[] = [
  CINDER_COMPONENT_SOURCE,
  CHAT_COMPONENT_SOURCE,
  EDITOR_COMPONENT_SOURCE,
  TERMINAL_COMPONENT_SOURCE,
];

let activeComponentSources: readonly ComponentSource[] = COMPONENT_SOURCES;

/**
 * The packages the playground documents right now: `COMPONENT_SOURCES`, unless a test has
 * substituted others with `overrideComponentSources`. Discovery, the watcher, documentation and
 * the routes read this, never the constant, so a test drives the whole server over synthetic
 * sources and never over the real ones.
 */
export function componentSources(): readonly ComponentSource[] {
  return activeComponentSources;
}

/** The Cinder source in force: the real one, or the synthetic one a test substituted. */
function activeCinderSource(): ComponentSource {
  return (
    activeComponentSources.find((source) => source.id === CINDER_COMPONENT_SOURCE.id) ??
    CINDER_COMPONENT_SOURCE
  );
}

/**
 * Substitute the packages the playground documents, returning the function that restores the
 * previous ones. Only tests call this: the dev server, the static export and the browser suites
 * never do, so they keep reading the real packages. It forgets every manifest read so far, and
 * the caller invalidates the discovery cache.
 *
 * @public
 */
export function overrideComponentSources(sources: readonly ComponentSource[]): () => void {
  const previous = activeComponentSources;
  activeComponentSources = sources;
  resetComponentExportNames();
  return () => {
    activeComponentSources = previous;
    resetComponentExportNames();
  };
}

/** Resolve a configured package source by its stable route identifier. */
export function componentSourceById(sourceId: string): ComponentSource | undefined {
  return activeComponentSources.find((source) => source.id === sourceId);
}
