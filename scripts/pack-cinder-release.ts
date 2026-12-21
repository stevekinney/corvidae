import { $, type BunPlugin } from 'bun';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import ts from 'typescript';
import { z } from 'zod';
import chatManifest from '../components/chat/package.json';
import cinderManifest from '../components/core/package.json';
import { ensureCinderGenerated } from '../components/core/scripts/ensure-cinder-generated.ts';
import editorManifest from '../components/editor/package.json';
import foundationManifest from '../components/foundation/package.json';
import tokensManifest from '../components/tokens/package.json';
import repositoryManifest from '../package.json';
import { emitDeclarationsForPackages } from '../packages/component-tooling/scripts/emit-declarations.ts';
import { familyPackageRoots } from '../packages/component-tooling/scripts/lib/component-families.ts';
import { sveltePlugin } from '../testing/testing/src/svelte-plugin.ts';
import {
  assertPackagePath,
  editorEntries,
  emitLibrary,
  exportConditionTargets,
  importTargets,
  isExampleDirectory,
  libraryImports,
  librarySideEffect,
  missingTargets,
  releaseExportTarget,
  releaseWorkspaceDirectories,
  rewriteWorkspaceSpecifiers,
  sourceConditionViolations,
  vendoredCollisions,
  vendoredDeclarationPath,
  vendoredSourceExports,
  workspaceImportClosure,
  workspaceSpecifiersIn,
  type ExportTarget,
} from './cinder-release-library.ts';
import publishedSurfaces from './published-exports.json';

const repositoryRoot = resolve(import.meta.dir, '..');
const metadataSchema = z.object({
  components: z.array(
    z.object({
      id: z.string().regex(/^[a-z\d-]+$/),
      artifacts: z.object({
        schema: z.string(),
        variables: z.string(),
        examples: z.string().optional(),
        constraints: z.string().optional(),
        enhancement: z.string().optional(),
      }),
    }),
  ),
});

const cinderEntries = {
  '.': './src/index.ts',
  './panel': './src/panel/index.ts',
  './icons': './src/components/icons/index.ts',
  './styles': './src/styles/index.css',
  './styles/all': './src/styles/all.css',
  './styles/tokens': './src/styles/tokens.css',
  './styles/foundation': './src/styles/foundation.css',
  './styles/utilities': './src/styles/utilities.css',
  './styles/json-highlight': './src/styles/json-highlight.css',
  './styles/guard': './src/styles/base-guard.ts',
  './utilities.css': './src/styles/token-utilities.css',
  './tokens': './src/tokens/index.json',
  './tokens/runtime': './src/tokens/runtime/index.ts',
  './tokens/registry': './src/tokens/registry.generated.ts',
  './tokens/resolver': './src/tokens/cinder.resolver.json',
  './highlighters/shiki': './src/highlighters/shiki/default.ts',
  './highlighters/shiki/curated': './src/highlighters/shiki/index.ts',
  './tokens/sets/colors': './src/tokens/sets/colors.tokens.json',
  './tokens/sets/components': './src/tokens/sets/components.tokens.json',
  './tokens/sets/foundation': './src/tokens/sets/foundation.tokens.json',
  './tokens/sets/semantic': './src/tokens/sets/semantic.tokens.json',
  './tokens/themes/dark': './src/tokens/themes/dark.tokens.json',
  './tokens/themes/light': './src/tokens/themes/light.tokens.json',
  './tokens/modes/motion-default': './src/tokens/modes/motion-default.tokens.json',
  './tokens/modes/motion-reduced': './src/tokens/modes/motion-reduced.tokens.json',
  './tokens/modes/motion-forced-reduced': './src/tokens/modes/motion-forced-reduced.tokens.json',
  './tokens/resolved/dark': './src/tokens/resolved/dark.json',
  './tokens/resolved/light': './src/tokens/resolved/light.json',
  './tokens/resolved/dark-reduced-motion': './src/tokens/resolved/dark-reduced-motion.json',
  './tokens/resolved/light-reduced-motion': './src/tokens/resolved/light-reduced-motion.json',
};

function addComponentEntries(
  entries: Map<string, string>,
  workspaceRoot: string,
  metadata: z.infer<typeof metadataSchema>,
  isCinder: boolean,
): Promise<void[]> {
  return Promise.all(
    metadata.components.map(async ({ id, artifacts }) => {
      const source = `./src/components/${id}`;
      if (isCinder) {
        entries.set(`./${id}`, `${source}/index.ts`);
        const stylesheet = `${source}/${id}.css`;
        // A family's component is staged at the path it had in Cinder (see `vendoredSources`).
        const roots = [workspaceRoot, ...familyWorkspaces.map(({ directory }) => directory)];
        const found = await Promise.all(
          roots.map((root) => Bun.file(join(root, stylesheet)).exists()),
        );
        if (found.includes(true)) entries.set(`./${id}/styles`, stylesheet);
      }
      for (const [kind, path] of Object.entries(artifacts)) {
        if (path === undefined) continue;
        // The manifest names the enhancement's copy in `.metadata/`; the export is the module
        // itself, vendored at its Cinder path, so its relative imports resolve.
        entries.set(
          `./${id}/${kind}`,
          kind === 'enhancement' && isCinder ? `${source}/${id}-enhancement.ts` : `./${path}`,
        );
      }
    }),
  );
}

function chatEntries(metadata: z.infer<typeof metadataSchema>): Map<string, string> {
  const entries = new Map<string, string>([['.', './src/index.ts']]);
  for (const { id, artifacts } of metadata.components) {
    const source = `./src/lib/components/${id}`;
    const prefix = id === 'chat' ? '' : `./${id.replace(/^chat-/, '')}`;
    if (prefix) entries.set(prefix, `${source}/index.ts`);
    entries.set(`${prefix || '.'}/styles`, `${source}/${id}.css`);
    for (const [kind, path] of Object.entries(artifacts)) {
      if (path !== undefined) entries.set(`${prefix || '.'}/${kind}`, `./${path}`);
    }
  }
  return entries;
}

async function addChatMetadataModules(
  stage: string,
  exports: Map<string, ExportTarget>,
): Promise<void> {
  await copyFile(
    join(repositoryRoot, 'packages/component-tooling/src/schema-types.ts'),
    join(stage, '.metadata/schema-types.d.ts'),
  );
  for (const [entry, target] of exports) {
    if (typeof target !== 'string') continue;
    const kind = entry.split('/').at(-1);
    if (kind !== 'schema' && kind !== 'variables') continue;
    const base = target.replace(/\.json$/, '');
    const value: unknown = await Bun.file(join(stage, target)).json();
    await Bun.write(join(stage, base + '.js'), `export default ${JSON.stringify(value)};\n`);
    const declaration =
      kind === 'schema'
        ? "import type { ComponentSchema } from '../schema-types.js';\ndeclare const value: ComponentSchema;"
        : 'declare const value: readonly string[];';
    await Bun.write(join(stage, base + '.d.ts'), `${declaration}\nexport default value;\n`);
    exports.set(entry, { types: base + '.d.ts', default: base + '.js' });
  }
}

function normalizeDeclarations(source: string, path: string): string {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const edits: { start: number; end: number; text: string }[] = [];
  const rewrite = (node: ts.Node | undefined) => {
    if (!node || !ts.isStringLiteralLike(node) || !node.text.startsWith('.')) return;
    let target = node.text.replace(/\.svelte$/, '.svelte.js').replace(/(?<!\.d)\.ts$/, '.js');
    if (!extname(target)) {
      const candidate = resolve(dirname(path), target);
      if (existsSync(candidate + '.d.ts')) target += '.js';
      else if (existsSync(join(candidate, 'index.d.ts')))
        target = target.replace(/\/$/, '') + '/index.js';
    }
    if (target !== node.text) {
      edits.push({ start: node.getStart(file), end: node.getEnd(), text: JSON.stringify(target) });
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      // Styles are loaded by the browser entry. They carry no declarations.
      if (
        !node.importClause &&
        ts.isStringLiteralLike(specifier) &&
        specifier.text.endsWith('.css')
      ) {
        edits.push({ start: node.getStart(file), end: node.getEnd(), text: '' });
        return;
      }
      rewrite(specifier);
    }
    if (ts.isExportDeclaration(node)) rewrite(node.moduleSpecifier);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      rewrite(node.argument.literal);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return edits
    .toSorted((left, right) => right.start - left.start)
    .reduce(
      (current, { start, end, text }) => current.slice(0, start) + text + current.slice(end),
      source,
    );
}

async function stageSchemas(stage: string): Promise<void> {
  const schemas = join(repositoryRoot, 'packages/component-tooling/src/schemas');
  const destination = join(stage, '.metadata/schemas');
  const copied = new Set<string>();
  for (const member of new Bun.Glob('**/*.json').scanSync({ cwd: stage, dot: true })) {
    const path = join(stage, member);
    const file = Bun.file(path);
    const document: unknown = await file.json();
    if (!document || typeof document !== 'object' || !('$schema' in document)) continue;
    const schema = document.$schema;
    if (typeof schema !== 'string' || URL.canParse(schema)) continue;

    const shared =
      /(?:^|\/)packages\/component-tooling\/src\/schemas\/([A-Za-z\d_.-]+\.json)$/.exec(
        schema,
      )?.[1];
    let reference = schema;
    if (shared) {
      const target = join(destination, shared);
      if (!copied.has(shared)) {
        await mkdir(destination, { recursive: true });
        await copyFile(join(schemas, shared), target);
        copied.add(shared);
      }
      reference = relative(dirname(path), target).split(sep).join('/');
      document.$schema = reference;
      await Bun.write(file, `${JSON.stringify(document, null, 2)}\n`);
    }

    const resolved = resolve(dirname(path), reference);
    if (!resolved.startsWith(`${stage}${sep}`) || !(await Bun.file(resolved).exists())) {
      throw new Error(`${member} refers to an unavailable package schema: ${reference}`);
    }
  }
}

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[\da-z-]+(?:\.[\da-z-]+)*)?$/i;
const { values } = parseArgs({
  options: {
    package: { type: 'string' },
    version: { type: 'string' },
    'markdown-version': { type: 'string' },
    'cinder-version': { type: 'string' },
    'conversationalist-version': { type: 'string' },
    'editor-version': { type: 'string' },
    outdir: { type: 'string' },
  },
});
const name = values.package;
const version = values.version;
const markdownVersion = values['markdown-version'];
const cinderVersion = values['cinder-version'];
const conversationalistVersion = values['conversationalist-version'];
// Chat's composer is the Editor's engine, so Chat names the published Editor.
const editorVersion = values['editor-version'];
if (
  (name !== 'cinder' && name !== 'editor' && name !== 'chat') ||
  !version ||
  !versionPattern.test(version) ||
  !markdownVersion ||
  !versionPattern.test(markdownVersion) ||
  (name !== 'cinder' && (!cinderVersion || !versionPattern.test(cinderVersion))) ||
  (name === 'chat' &&
    (!conversationalistVersion || !versionPattern.test(conversationalistVersion))) ||
  (name === 'chat' && (!editorVersion || !versionPattern.test(editorVersion))) ||
  !values.outdir
) {
  throw new Error(
    'Usage: bun scripts/pack-cinder-release.ts --package <cinder|editor|chat> --version <semver> --markdown-version <semver> [--cinder-version <semver>] [--conversationalist-version <semver>] [--editor-version <semver>] --outdir <directory>',
  );
}
const isCinder = name === 'cinder';
const workspaceDirectory = releaseWorkspaceDirectories[name];
const workspaceRoot = join(repositoryRoot, workspaceDirectory);
const manifests = { cinder: cinderManifest, editor: editorManifest, chat: chatManifest };
const sourceManifest = manifests[name];
const outputDirectory = resolve(values.outdir);
const catalog = new Map(Object.entries(repositoryManifest.catalog));
const publicDependencies = new Map([
  ['@lostgradient/markdown', markdownVersion],
  ['@lostgradient/cinder', cinderVersion],
  ['conversationalist', conversationalistVersion],
  ['@lostgradient/editor', editorVersion],
]);
const dependencies = new Map<string, string>();
// Cinder's family workspaces (`familyPackageRoots`): private, so their sources are vendored like
// foundation's, at the `src/components/<name>` paths they had in Cinder.
type VendoredManifest = {
  name: string;
  exports: Record<string, unknown>;
  dependencies: Record<string, string>;
};
const familyWorkspaces = familyPackageRoots(join(repositoryRoot, 'components/core')).map(
  (directory) => ({
    directory,
    manifest: {
      dependencies: {},
      ...JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')),
    } as VendoredManifest,
  }),
);
// Cinder vendors the tokens, foundation and family workspaces' sources into its own `src`, so it
// publishes their runtime dependencies in place of the workspaces.
const vendoredWorkspaces: VendoredManifest[] = isCinder
  ? [tokensManifest, foundationManifest, ...familyWorkspaces.map(({ manifest }) => manifest)]
  : [];
// Chat and Editor vendor only the foundation modules they import (see `vendorFoundationClosure`),
// so the foundation workspace is never one of their published dependencies.
const vendoredNames = new Set([
  ...vendoredWorkspaces.map((manifest) => manifest.name),
  foundationManifest.name,
]);
const releasedDependencies = [
  ...Object.entries(sourceManifest.dependencies),
  ...vendoredWorkspaces.flatMap((manifest) => Object.entries(manifest.dependencies)),
];
for (const [dependency, specifier] of releasedDependencies) {
  if (dependency === 'svelte' || vendoredNames.has(dependency)) continue;
  const resolved =
    specifier === 'catalog:' ? catalog.get(dependency) : publicDependencies.get(dependency);
  if (!resolved) throw new Error(`No release version for ${dependency}`);
  dependencies.set(dependency, resolved);
}

const peerDependencies = new Map([['svelte', `^${repositoryManifest.catalog.svelte}`]]);
if (!isCinder) {
  for (const [dependency, dependencyVersion] of dependencies) {
    if (
      dependency.startsWith('@milkdown/') ||
      dependency.startsWith('prosemirror-') ||
      publicDependencies.has(dependency)
    ) {
      peerDependencies.set(dependency, dependencyVersion);
    }
  }
}

const cinderWorkspace = join(repositoryRoot, 'components/core');
const tokensWorkspace = join(repositoryRoot, 'components/tokens');
const foundationWorkspace = join(repositoryRoot, 'components/foundation');
// The private workspaces Cinder vendors, in the order they are staged. A workspace's root barrel is
// never vendored (Cinder keeps its own), so its bare specifier names the module it would mean, or
// nothing, and a release that imports one fails instead of publishing a wrong barrel.
const foundationExports = vendoredSourceExports(foundationManifest.exports);
const vendoredSources: {
  manifest: { name: string };
  directory: string;
  exports: Record<string, string>;
  /** The workspace's own entry files, which Cinder never publishes (it keeps its own). */
  ownFiles: readonly string[];
}[] = [
  {
    manifest: tokensManifest,
    directory: tokensWorkspace,
    exports: {
      ...vendoredSourceExports(tokensManifest.exports),
      '.': './src/tokens/runtime/index.ts',
    },
    ownFiles: ['src/index.ts', '.types/src/index.d.ts'],
  },
  {
    manifest: foundationManifest,
    directory: foundationWorkspace,
    exports: foundationExports,
    ownFiles: ['src/index.ts', '.types/src/index.d.ts'],
  },
  // A family's barrel, stylesheet entry and ambient declarations are its own; Cinder's root
  // barrel and `styles/index.css` already name every component.
  ...familyWorkspaces.map(({ manifest, directory }) => ({
    manifest,
    directory,
    exports: vendoredSourceExports(manifest.exports),
    ownFiles: [
      'src/index.ts',
      '.types/src/index.d.ts',
      'src/styles/index.css',
      'src/ambient.d.ts',
      '.types/src/ambient.d.ts',
    ],
  })),
];
const foundationDependencies = new Map<string, string>(
  Object.entries(foundationManifest.dependencies),
);

/**
 * Chat and Editor import helpers from the private foundation workspace, which no consumer can
 * install. The release copies the closure of the foundation modules they import, sources and
 * declarations, into the stage's `src` and `.types/src` under the paths foundation gives them, and
 * rewrites each `@lostgradient/foundation/...` specifier to a relative path, so the published
 * files name no foundation package. A foundation module's third-party imports become published
 * dependencies of the package.
 */
async function vendorFoundationClosure(stage: string): Promise<void> {
  const packageName = foundationManifest.name;
  const stageFiles = [
    ...new Bun.Glob('{src,.types}/**/*.{ts,svelte,css}').scanSync({ cwd: stage }),
  ];
  const seeds = new Set<string>();
  for (const path of stageFiles) {
    const text = await Bun.file(join(stage, path)).text();
    for (const specifier of workspaceSpecifiersIn(text, path, packageName)) seeds.add(specifier);
  }
  if (seeds.size === 0) return;
  const closure = workspaceImportClosure({
    packageName,
    exports: foundationExports,
    directory: foundationWorkspace,
    seeds,
  });
  const vendored = closure.files.flatMap((path) => {
    const declaration = vendoredDeclarationPath(path);
    return declaration === undefined ? [path] : [path, declaration];
  });
  const collisions = vendoredCollisions(vendored, (path) => existsSync(join(stage, path)));
  if (collisions.length > 0) {
    throw new Error(
      `The ${packageName} workspace would overwrite ${name} files:\n${collisions.join('\n')}`,
    );
  }
  for (const path of vendored) {
    if (!existsSync(join(foundationWorkspace, path))) {
      throw new Error(`${packageName} has no ${path} to vendor into ${name}`);
    }
    await mkdir(dirname(join(stage, path)), { recursive: true });
    await copyFile(join(foundationWorkspace, path), join(stage, path));
  }
  for (const dependency of closure.packages) {
    if (dependency === 'svelte' || dependencies.has(dependency)) continue;
    const specifier = foundationDependencies.get(dependency);
    const resolved =
      specifier === 'catalog:' ? catalog.get(dependency) : publicDependencies.get(dependency);
    if (!resolved)
      throw new Error(`No release version for ${dependency}, which ${packageName} needs`);
    dependencies.set(dependency, resolved);
  }
  for (const path of new Bun.Glob('{src,.types}/**/*.{ts,svelte,css}').scanSync({ cwd: stage })) {
    const file = join(stage, path);
    const source = await Bun.file(file).text();
    const text = rewriteWorkspaceSpecifiers({
      text: source,
      file,
      packageName,
      exports: foundationExports,
      targetRoot: join(stage, path.startsWith('.types/') ? '.types/src' : 'src'),
    });
    if (text !== source) await Bun.write(file, text);
  }
}

await ensureCinderGenerated({ stdout: 2 });
if (isCinder) {
  // One process per share of the vendored workspaces, never one per workspace: each family is a
  // workspace, and a process each cost more than the release's deadline. The workspaces go in
  // dependency order, and Cinder's own declarations come after them, since it depends on every
  // family: a cold tree has no `.types` for a package to read until its dependency has emitted.
  await emitDeclarationsForPackages(vendoredSources.map(({ directory }) => directory));
}
await $`bun run types 1>&2`.cwd(cinderWorkspace);
if (!isCinder) {
  // The foundation modules a package imports are vendored with their declarations.
  await $`bun run types 1>&2`.cwd(foundationWorkspace);
  await $`bun run metadata 1>&2`.cwd(workspaceRoot);
  await $`bun run types 1>&2`.cwd(workspaceRoot);
}

const metadata = metadataSchema.parse(
  await Bun.file(join(workspaceRoot, '.metadata/components.json')).json(),
);
const entries =
  name === 'chat'
    ? chatEntries(metadata)
    : isCinder
      ? new Map(Object.entries(cinderEntries))
      : editorEntries(publishedSurfaces.packages['@lostgradient/editor'].exports);
entries.set('./package.json', './package.json');
entries.set('./manifest', './.metadata/components.json');
// The tokens each component's stylesheets read, which the Cinder MCP inverts into `readBy`.
entries.set('./token-readers', './.metadata/token-readers.json');
if (isCinder) {
  entries.set('./markup-reference', './markup-reference.md');
  // The authored guidance the Cinder MCP serves, which the `metadata` task writes with the manifest.
  entries.set('./guidance', './.metadata/guidance.json');
  // The settled decisions the Cinder MCP serves beside a component's and a rule's claims.
  entries.set('./decisions', './.metadata/decisions.json');
}
if (name !== 'chat') await addComponentEntries(entries, workspaceRoot, metadata, isCinder);
const testOnly =
  /(?:^|\/)(?:__tests__|__fixtures__|[^/]+[-.]fixtures?(?:\.[^/]+)?|[^/]+\.(?:test|spec|test-support)\.[^/]+)$/;
const tokenVersionFile = 'src/tokens/runtime/package-version.generated';
const tokenVersionLiteral = JSON.stringify(version);
const tokenVersionSource = `export const VERSION = ${tokenVersionLiteral};\n`;

/**
 * Cinder vendors the sources of the tokens, foundation and family workspaces beside its own, and the
 * build resolves their third-party imports from here. Core no longer lists a package only a vendored
 * workspace imports (`@lucide/svelte`), so each workspace's installed packages are staged in one
 * `node_modules`, the first workspace listed winning a name. Bundled dependencies are copied so
 * Bun's chunk source paths stay within the scratch tree; external dependencies can remain linked.
 */
const bundledDependencies = new Set(['@lucide/svelte']);
async function linkVendoredNodeModules(scratchRoot: string, workspaces: string[]): Promise<void> {
  const target = join(scratchRoot, 'node_modules');
  await mkdir(target);
  async function stageDependency(
    packageName: string,
    source: string,
    destination: string,
  ): Promise<void> {
    if (existsSync(destination)) return;
    if (bundledDependencies.has(packageName)) {
      await cp(source, destination, { recursive: true, dereference: true });
    } else {
      await symlink(source, destination);
    }
  }
  for (const workspace of workspaces) {
    const installed = join(workspace, 'node_modules');
    if (!existsSync(installed)) continue;
    for (const entry of readdirSync(installed, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.name.startsWith('@')) {
        await mkdir(join(target, entry.name), { recursive: true });
        for (const scoped of readdirSync(join(installed, entry.name))) {
          await stageDependency(
            `${entry.name}/${scoped}`,
            join(installed, entry.name, scoped),
            join(target, entry.name, scoped),
          );
        }
        continue;
      }
      await stageDependency(entry.name, join(installed, entry.name), join(target, entry.name));
    }
  }
}

const scratch = await mkdtemp(join(tmpdir(), `corvidae-${name}-release-`));
try {
  const stage = join(scratch, 'package');
  await mkdir(stage);
  // Cinder builds from the staged tree, where the vendored workspaces' sources sit beside its own, so
  // the stage resolves the build's third-party imports through the workspace's `node_modules`.
  const sourceRoot = isCinder ? stage : workspaceRoot;
  if (isCinder) {
    await linkVendoredNodeModules(scratch, [
      workspaceRoot,
      foundationWorkspace,
      tokensWorkspace,
      ...familyWorkspaces.map(({ directory }) => directory),
    ]);
  }
  for (const directory of ['src', '.types', '.metadata']) {
    await cp(join(workspaceRoot, directory), join(stage, directory), {
      recursive: true,
      filter: (path) =>
        relative(workspaceRoot, path) !== join('.metadata', 'component-facts.json') &&
        !testOnly.test(path) &&
        !isExampleDirectory(relative(workspaceRoot, path)),
    });
  }
  if (isCinder) {
    // The tokens and foundation workspaces are private, so their sources and declarations are
    // published as Cinder's own, under the paths they had before the workspaces were split out.
    // A workspace's own root barrel is not Cinder's; Cinder keeps its own.
    for (const { manifest, directory, ownFiles: barrels } of vendoredSources) {
      const vendored = ['src', '.types'].flatMap((subdirectory) =>
        [...new Bun.Glob('**/*').scanSync({ cwd: join(directory, subdirectory), dot: true })]
          .map((member) => `${subdirectory}/${member}`)
          .filter((path) => !testOnly.test(path) && statSync(join(directory, path)).isFile()),
      );
      const collisions = vendoredCollisions(
        vendored,
        (path) => existsSync(join(stage, path)),
        barrels,
      );
      if (collisions.length > 0) {
        throw new Error(
          `The ${manifest.name} workspace would overwrite Cinder files:\n${collisions.join('\n')}`,
        );
      }
      for (const path of vendored) {
        if (barrels.includes(path)) continue;
        await mkdir(dirname(join(stage, path)), { recursive: true });
        await copyFile(join(directory, path), join(stage, path));
      }
    }
    for (const path of new Bun.Glob('{src,.types}/**/*.{ts,svelte,css}').scanSync({
      cwd: stage,
      dot: true,
    })) {
      const file = join(stage, path);
      const source = await Bun.file(file).text();
      let text = source;
      for (const { manifest, exports } of vendoredSources) {
        text = rewriteWorkspaceSpecifiers({
          text,
          file,
          packageName: manifest.name,
          exports,
          targetRoot: join(stage, path.startsWith('.types/') ? '.types/src' : 'src'),
        });
      }
      if (text !== source) await Bun.write(file, text);
    }
  } else {
    await vendorFoundationClosure(stage);
  }
  await stageSchemas(stage);
  if (isCinder) {
    await Bun.write(join(stage, `${tokenVersionFile}.ts`), tokenVersionSource);
    await Bun.write(
      join(stage, `.types/${tokenVersionFile}.d.ts`),
      `export declare const VERSION: ${tokenVersionLiteral};\n`,
    );
  }
  for (const path of new Bun.Glob('**/*.d.ts').scanSync({ cwd: stage, dot: true })) {
    if (!path.startsWith('.types/')) continue;
    const file = Bun.file(join(stage, path));
    const source = await file.text();
    const normalized = normalizeDeclarations(source, join(stage, path));
    if (normalized !== source) await Bun.write(file, normalized);
  }
  const exports = new Map<string, ExportTarget>();
  const modules = new Set<string>();
  for (const [entry, path] of entries) {
    assertPackagePath(`export ${entry}`, path);
    if (path.endsWith('.ts')) modules.add(join(sourceRoot, path));
    exports.set(entry, releaseExportTarget(path));
  }
  const sourceConditions = sourceConditionViolations(exports);
  if (sourceConditions.length > 0) {
    throw new Error(`Exports resolve to TypeScript source:\n${sourceConditions.join('\n')}`);
  }
  // The private `#name` imports are published too, so they get the checks the exports get.
  const imports = 'imports' in sourceManifest ? libraryImports(sourceManifest.imports) : undefined;
  const importFiles = imports ? importTargets(imports) : [];
  const sourceImports = sourceConditionViolations(importFiles);
  if (sourceImports.length > 0) {
    throw new Error(`Imports resolve to TypeScript source:\n${sourceImports.join('\n')}`);
  }

  if (name === 'chat') await addChatMetadataModules(stage, exports);

  const serverSources: BunPlugin = {
    name: 'cinder-release-server-sources',
    setup(builder) {
      builder.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
    },
  };
  // Bun includes source paths in split chunks relative to the process working directory. Build
  // from the isolated stage so its random parent cannot change the published JavaScript.
  const previousDirectory = process.cwd();
  if (isCinder) process.chdir(sourceRoot);
  let result: Awaited<ReturnType<typeof Bun.build>>;
  try {
    result = await Bun.build({
      entrypoints: [...modules].toSorted(),
      root: join(sourceRoot, 'src'),
      outdir: join(stage, 'dist'),
      naming: { entry: '[dir]/[name].js', chunk: 'chunks/[name]-[hash].js' },
      splitting: true,
      target: 'node',
      format: 'esm',
      external: [...dependencies.keys(), 'svelte'].filter(
        (dependency) => !bundledDependencies.has(dependency),
      ),
      plugins: [serverSources, sveltePlugin({ generate: 'server', development: false })],
    });
  } finally {
    if (isCinder) process.chdir(previousDirectory);
  }
  if (!result.success) throw new AggregateError(result.logs, `Failed to build ${name} for Node`);
  // The `browser` and `svelte` conditions resolve here. A Svelte-aware bundler compiles it with
  // no dependency-optimizer configuration, because nothing in it is TypeScript but the components.
  await emitLibrary(join(stage, 'src'), join(stage, 'lib'));
  await Bun.write(join(stage, 'dist/stylesheet.d.ts'), 'export {};\n');
  await copyFile(join(repositoryRoot, 'LICENSE'), join(stage, 'LICENSE'));
  await copyFile(join(workspaceRoot, 'README.md'), join(stage, 'README.md'));
  if (isCinder) {
    await copyFile(join(workspaceRoot, 'CHANGELOG.md'), join(stage, 'CHANGELOG.md'));
    await copyFile(join(workspaceRoot, 'markup-reference.md'), join(stage, 'markup-reference.md'));
  }
  await Bun.write(
    join(stage, 'package.json'),
    JSON.stringify({
      name: sourceManifest.name,
      version,
      description: {
        cinder: 'Cinder Svelte components and design tokens',
        editor: 'Cinder Markdown editors and review components',
        chat: 'Cinder Svelte components for chat and agent conversations',
      }[name],
      type: 'module',
      license: repositoryManifest.license,
      repository: {
        type: 'git',
        url: 'git+https://github.com/stevekinney/corvidae.git',
        directory: workspaceDirectory,
      },
      files: [
        'dist',
        'lib',
        'src',
        '.types',
        '.metadata',
        ...(isCinder ? ['CHANGELOG.md', 'markup-reference.md'] : []),
      ],
      exports: Object.fromEntries(
        [...exports.entries()].toSorted(([left], [right]) => left.localeCompare(right)),
      ),
      dependencies: Object.fromEntries(dependencies),
      peerDependencies: Object.fromEntries(peerDependencies),
      ...(imports ? { imports } : {}),
      sideEffects: sourceManifest.sideEffects.map(librarySideEffect),
      publishConfig: { access: 'public' },
    }),
  );
  const missing = await missingTargets(stage, [
    ...[...exports].flatMap(([entry, target]) =>
      exportConditionTargets(target).map(([, path]) => [entry, path] as const),
    ),
    ...importFiles,
  ]);
  if (missing.length > 0) throw new Error(`The package is missing files:\n${missing.join('\n')}`);
  await mkdir(outputDirectory, { recursive: true });
  await $`npm pack --ignore-scripts --json --pack-destination ${outputDirectory}`.cwd(stage);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
