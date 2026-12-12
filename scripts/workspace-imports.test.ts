import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';
import ts from 'typescript';

import {
  directoryGlob,
  workspaceChildDirectoryNames,
  workspaceParentDirectories,
} from './workspace-directories.ts';
import { declaresImportSpecifier } from './workspace-exports';
import {
  isInsideDirectory,
  readAliasTargets,
  resolveAliasImport,
} from './workspace-import-alias.ts';

const root = join(import.meta.dir, '..');
const standaloneFixtures = ['packages/velveteen/tests/reference'];
// A standalone application owns its source and framework configuration. Its
// enclosing workspace owns the orchestration scripts that create and run it.
function isStandaloneFixtureSource(file: string): boolean {
  return file.startsWith('src/') || /(?:^|\/)[^/]+\.config\.ts$/.test(file);
}
type Manifest = {
  name: string;
  exports?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

async function readManifest(path: string): Promise<Manifest> {
  return Bun.file(join(root, path, 'package.json')).json();
}

// COR-1284 renamed every workspace to its public name, so "internal" can no longer be recognized
// by a scope prefix: the root catalog carries an external @lostgradient/environmentalist under
// the very same scope as every internal workspace, and armorer and conversationalist are
// unscoped. Membership in the actual set of workspace names, discovered from disk once at module
// load, is the only discriminator that still distinguishes an internal edge from an external one.
const internalWorkspaceExports = new Map<string, unknown>(
  workspaceParentDirectories.flatMap((directory) =>
    workspaceChildDirectoryNames(root, directory).flatMap((name): [string, unknown][] => {
      const manifestPath = join(root, directory, name, 'package.json');
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
        return [[manifest.name, manifest.exports]];
      } catch {
        return [];
      }
    }),
  ),
);
const internalWorkspaceNames = new Set<string>(internalWorkspaceExports.keys());

/** The `@scope/name` or bare first segment a specifier names, subpath dropped. */
function packageRootOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

// Former names from before this workspace consolidated under its old internal scope, and from
// before COR-1284 reinstated the two public unscoped names below. Bare `armorer` and
// `conversationalist` are deliberately absent: COR-1284 made them current again, not retired.
// `@lostgradient/weft-ui` is the UI's workspace, which COR-1455 folded into Weft's `./ui` entry.
const formerPackageNames = [
  'bureau',
  'memory',
  'skills',
  'interoperability',
  '@lostgradient/interoperability',
  'lifecycle',
  '@cinder/testing',
  '@cinder/chat-room-lab',
  '@lostgradient/weft-ui',
  '@lostgradient/embeddings',
  '@lostgradient/tool-protocol',
  '@lostgradient/skills',
];

function isFormerPackageName(name: string): boolean {
  return (
    name.startsWith('@repo/') ||
    formerPackageNames.some((former) => name === former || name.startsWith(`${former}/`))
  );
}

function externalPackageName(specifier: string): string | undefined {
  if (/^(?:[./$#]|bun(?::|$)|virtual:|file:|cloudflare:)/.test(specifier) || isBuiltin(specifier))
    return undefined;
  const root = packageRootOf(specifier);
  return internalWorkspaceNames.has(root) ? undefined : root;
}

function assertExternalDeclaration(
  name: string,
  dependencies: Record<string, string>,
  location: string,
): void {
  const external = externalPackageName(name);
  if (external === undefined) return;
  const typePackage = `@types/${external.replace(/^@/, '').replace('/', '__')}`;
  expect(
    dependencies[external] ?? dependencies[typePackage],
    `${location} imports undeclared ${external}`,
  ).toBeString();
}

function importedPackageNames(source: string, path: string): Set<string> {
  const code = path.endsWith('.svelte')
    ? Array.from(source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g), (match) => match[1]).join(
        '\n',
      )
    : source;
  const tree = ts.createSourceFile(
    path,
    code,
    { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone },
    false,
  );
  const names = new Set<string>();
  function visit(node: ts.Node): void {
    const specifier = moduleSpecifier(node);
    if (specifier !== undefined) names.add(specifier);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return names;
}

function moduleSpecifier(node: ts.Node): string | undefined {
  const value = moduleSpecifierNode(node);
  return value && ts.isStringLiteralLike(value) ? value.text : undefined;
}

function moduleSpecifierNode(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
    return node.moduleReference.expression;
  if (ts.isCallExpression(node) && isModuleLoadingCall(node.expression)) return node.arguments[0];
  return undefined;
}

function isModuleLoadingCall(expression: ts.LeftHandSideExpression): boolean {
  if (expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isIdentifier(expression)) return expression.text === 'require';
  if (!ts.isPropertyAccessExpression(expression)) return false;
  const receiver = expression.expression;
  if (ts.isIdentifier(receiver) && receiver.text === 'Bun') {
    return expression.name.text === 'resolve' || expression.name.text === 'resolveSync';
  }
  // A `mock.module` specifier the workspace cannot resolve registers a virtual module that only
  // intercepts imports made before the real package loads, so it silently stops mocking in a
  // shared-process test run (COR-1296). Mocked packages must be declared like imported ones.
  if (ts.isIdentifier(receiver) && receiver.text === 'mock')
    return expression.name.text === 'module';
  if (expression.name.text !== 'resolve') return false;
  return (
    (ts.isIdentifier(receiver) && receiver.text === 'require') ||
    (ts.isMetaProperty(receiver) && receiver.keywordToken === ts.SyntaxKind.ImportKeyword)
  );
}

async function readWorkspaceSources(directory: string, sourceDirectory = directory) {
  const nestedFixtures = standaloneFixtures
    .filter((fixture) => fixture.startsWith(`${sourceDirectory}/`))
    .map((fixture) => fixture.slice(sourceDirectory.length + 1));
  const insideStandaloneFixture = standaloneFixtures.includes(sourceDirectory);
  // A nested directory with its own package.json is a standalone package (for example a project
  // that installs only from the registry): it declares its own dependencies, not this workspace's.
  const nestedPackages = Array.from(
    new Bun.Glob('**/package.json').scanSync({ cwd: join(root, sourceDirectory) }),
  )
    .filter((manifest) => manifest !== 'package.json' && !/(^|\/)node_modules\//.test(manifest))
    .map((manifest) => manifest.slice(0, -'package.json'.length))
    .filter(
      (nested) =>
        !standaloneFixtures.some((fixture) => `${sourceDirectory}/${nested}`.startsWith(fixture)),
    );
  const files = Array.from(
    new Bun.Glob('**/*.{ts,tsx,svelte}').scanSync({ cwd: join(root, sourceDirectory) }),
  ).filter(
    (file) =>
      !/(^|\/)(node_modules|build|dist|coverage|\.svelte-kit)\//.test(file) &&
      !nestedPackages.some((nested) => file.startsWith(nested)) &&
      (insideStandaloneFixture
        ? isStandaloneFixtureSource(file)
        : !nestedFixtures.some(
            (fixture) =>
              file.startsWith(`${fixture}/`) &&
              isStandaloneFixtureSource(file.slice(fixture.length + 1)),
          )),
  );
  const pendingFiles = files.entries();
  const sources: { file: string; source: string }[] = [];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (const [position, file] of pendingFiles) {
        const source = await Bun.file(join(root, sourceDirectory, file)).text();
        sources[position] = { file, source };
      }
    }),
  );
  return sources;
}

const browserFixturesDirectory = 'testing/browser-fixtures';

describe('workspace imports', () => {
  test('a nested directory with its own package.json is not its workspace source', async () => {
    const sources = await readWorkspaceSources('testing/workerd');
    const files = sources.map(({ file }) => file);
    expect(files).toContain('src/index.ts');
    expect(files.filter((file) => file.startsWith('consumer/'))).toEqual([]);
  });
  test('import scanning finds former package names without treating text fixtures as imports', () => {
    const source = `
      import { createConversation } from 'conversationalist';
      export { tool } from 'armorer';
      const runtime = import('@lostgradient/weft/storage');
      const example = "import { fake } from 'bureau';";
    `;
    expect(importedPackageNames(source, 'consumer.ts')).toEqual(
      new Set(['conversationalist', 'armorer', '@lostgradient/weft/storage']),
    );
  });
  test('scans type imports, CommonJS imports and explicit module resolution', () => {
    const source = `
      type Tool = import('armorer').Tool;
      import Memory = require('memory');
      const workflow = require('@lostgradient/weft');
      const lifecycle = require.resolve('lifecycle');
      const editor = import.meta.resolve('@lostgradient/editor');
      const editorSource = Bun.resolveSync('@lostgradient/editor', import.meta.dir);
      const chatSource = await Bun.resolve('@lostgradient/chat', import.meta.dir);
      mock.module('@floating-ui/dom', () => ({}));
      const ignored = "require('bureau')";
    `;
    expect(importedPackageNames(source, 'consumer.ts')).toEqual(
      new Set([
        'armorer',
        'memory',
        '@lostgradient/weft',
        'lifecycle',
        '@lostgradient/editor',
        '@lostgradient/editor',
        '@lostgradient/chat',
        '@floating-ui/dom',
      ]),
    );
  });
  test('accepts cloudflare: runtime modules and still refuses an undeclared package', () => {
    const source = `
      import { DurableObject } from 'cloudflare:workers';
      import { env } from 'cloudflare:test';
    `;
    for (const name of importedPackageNames(source, 'worker.ts')) {
      expect(() => assertExternalDeclaration(name, {}, 'worker.ts')).not.toThrow();
    }
    expect(() => assertExternalDeclaration('cloudflare', {}, 'worker.ts')).toThrow();
    expect(() => assertExternalDeclaration('cloudflared-tools', {}, 'worker.ts')).toThrow();
    expect(() => assertExternalDeclaration('undeclared-package', {}, 'worker.ts')).toThrow();
  });
  test('resolves a ~/ import through the workspace tsconfig paths and keeps every other import a package', () => {
    const interborough = 'applications/interborough';
    const targets = readAliasTargets(root, interborough);
    expect(targets).toEqual(['./*']);
    expect(resolveAliasImport('~/fixtures/service.ts', interborough, targets)).toBe(
      `${interborough}/fixtures/service.ts`,
    );
    // A specifier that is not the alias, or a workspace that maps no alias, resolves to nothing.
    expect(resolveAliasImport('@lostgradient/weft', interborough, targets)).toBeUndefined();
    expect(readAliasTargets(root, 'packages/velveteen')).toEqual([]);
    expect(resolveAliasImport('~/x.ts', 'packages/velveteen', [])).toBeUndefined();
    // The alias stays a package named `~` where nothing maps it, and an undeclared one still fails.
    expect(() => assertExternalDeclaration('~/x.ts', {}, 'consumer.ts')).toThrow();
    expect(() => assertExternalDeclaration('undeclared-package', {}, 'consumer.ts')).toThrow();
    // A mapping that leaves the workspace is caught by the containment check, not allowed through.
    const escaped = resolveAliasImport('~/../../packages/x.ts', interborough, targets);
    expect(escaped).toBe('packages/x.ts');
    expect(isInsideDirectory(escaped!, interborough)).toBe(false);
    expect(isInsideDirectory(`${interborough}/src/a.ts`, interborough)).toBe(true);
    expect(isInsideDirectory(`${interborough}-other/a.ts`, interborough)).toBe(false);
  });
  test('finds namespace exports and escaped require names without scanning examples or AMD calls', () => {
    const source = `
      export * as workflow from '@lostgradient/weft';
      const runtime = req\\u0075ire.resolve('@lostgradient/lifecycle');
      const example = "import('@lostgradient/bureau')";
      // require('@lostgradient/memory');
      define(['@lostgradient/skills'], () => {});
      const load = require;
      load('armorer');
    `;
    expect(importedPackageNames(source, 'consumer.ts')).toEqual(
      new Set(['@lostgradient/weft', '@lostgradient/lifecycle']),
    );
  });
  test('scans each Svelte script block without treating markup as an import', () => {
    const source = `
      <script module>export * as library from '@lostgradient/cinder';</script>
      <script lang="ts">import type { Message } from '@lostgradient/chat';</script>
      <p>require('@lostgradient/bureau')</p>
    `;
    expect(importedPackageNames(source, 'consumer.svelte')).toEqual(
      new Set(['@lostgradient/cinder', '@lostgradient/chat']),
    );
  });
  test.each([
    './package.json',
    'testing/browser-fixtures/package.json',
    'scripts/groom/package.json',
    ...standaloneFixtures.map((fixture) => `${fixture}/package.json`),
    ...new Bun.Glob(`${directoryGlob(workspaceParentDirectories)}/*/package.json`).scanSync({
      cwd: root,
    }),
  ])(
    '%s source imports use declared dependencies and declared public entry points',
    async (path) => {
      const directory = path.slice(0, -'/package.json'.length);
      const manifest = await readManifest(directory);
      let dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
      if (directory === browserFixturesDirectory) {
        // The fixtures workspace declares the workspaces it imports, which keeps them out of the
        // root manifest and so out of every task's cache key. Its external tooling still resolves
        // from the root, where the root's own browser commands need it too.
        const rootManifest = await readManifest('.');
        dependencies = {
          ...rootManifest.dependencies,
          ...rootManifest.devDependencies,
          ...dependencies,
        };
      }
      const sourceTree = directory === '.' ? 'scripts' : directory;
      const aliasTargets = readAliasTargets(root, directory);
      const sources = await readWorkspaceSources(directory, sourceTree);
      for (const { file, source } of sources.filter(
        ({ file }) =>
          directory !== '.' || !(file.startsWith('browser-fixtures/') || file.startsWith('groom/')),
      )) {
        expect(source, `${directory}/${file} suppresses TypeScript checking`).not.toMatch(
          /^\s*\/\/\s*@ts-(?:nocheck|ignore)\b/m,
        );
        for (const name of importedPackageNames(source, file)) {
          // A `~/` import is a file of the workspace's own tree through its tsconfig `paths`, so
          // the package rules below apply to what it resolves to, never to a package named `~`.
          const aliased = resolveAliasImport(name, directory, aliasTargets);
          if (aliased !== undefined) {
            expect(
              isInsideDirectory(aliased, sourceTree),
              `${directory}/${file} imports ${name}, which resolves to ${aliased} outside ${sourceTree}`,
            ).toBe(true);
            continue;
          }
          expect(
            isFormerPackageName(name),
            `${directory}/${file} imports former package ${name}`,
          ).toBe(false);
          assertExternalDeclaration(name, dependencies, `${directory}/${file}`);
          const importedRoot = packageRootOf(name);
          if (!internalWorkspaceNames.has(importedRoot)) continue;
          expect(
            declaresImportSpecifier(name, importedRoot, internalWorkspaceExports.get(importedRoot)),
            `${directory}/${file} imports ${name}, which ${importedRoot} does not export`,
          ).toBe(true);
          if (
            file.startsWith('src/') &&
            !/(^|\/)(?:test|tests|fixtures|examples|__fixtures__|__test-helpers__)\/|(?:\.|-)(?:test|spec|fixture)(?:\.|-)/.test(
              file,
            )
          ) {
            expect(importedRoot, `${directory}/${file} imports its own public barrel`).not.toBe(
              manifest.name,
            );
          }
          if (importedRoot !== manifest.name) {
            expect(
              dependencies[importedRoot],
              `${directory}/${file} imports undeclared ${importedRoot}`,
            ).toBe('workspace:*');
          }
        }
      }
    },
  );
  test('manifests do not retain former package identities', async () => {
    for (const path of new Bun.Glob(
      `${directoryGlob(workspaceParentDirectories)}/*/package.json`,
    ).scanSync({
      cwd: root,
    })) {
      const manifest = await readManifest(path.slice(0, -'/package.json'.length));
      for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
        expect(isFormerPackageName(name), `${manifest.name} declares former package ${name}`).toBe(
          false,
        );
      }
    }
  });
});
