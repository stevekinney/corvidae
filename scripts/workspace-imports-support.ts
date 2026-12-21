import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';
import ts from 'typescript';

import {
  workspaceChildDirectoryNames,
  workspaceParentDirectories,
} from './workspace-directories.ts';

export const root = join(import.meta.dir, '..');
export const standaloneFixtures = ['packages/velveteen/tests/reference'];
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

export async function readManifest(path: string): Promise<Manifest> {
  return Bun.file(join(root, path, 'package.json')).json();
}

// COR-1284 renamed every workspace to its public name, so "internal" can no longer be recognized
// by a scope prefix: the root catalog carries an external @lostgradient/environmentalist under
// the very same scope as every internal workspace, and armorer and conversationalist are
// unscoped. Membership in the actual set of workspace names, discovered from disk once at module
// load, is the only discriminator that still distinguishes an internal edge from an external one.
export const internalWorkspaceExports = new Map<string, unknown>(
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
export const internalWorkspaceNames = new Set<string>(internalWorkspaceExports.keys());

/** The `@scope/name` or bare first segment a specifier names, subpath dropped. */
export function packageRootOf(specifier: string): string {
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

export function isFormerPackageName(name: string): boolean {
  return (
    name.startsWith('@repo/') ||
    formerPackageNames.some((former) => name === former || name.startsWith(`${former}/`))
  );
}

function externalPackageName(specifier: string): string | undefined {
  if (/^(?:[./$#]|bun(?::|$)|virtual:|file:|cloudflare:)/.test(specifier) || isBuiltin(specifier))
    return undefined;
  const packageRoot = packageRootOf(specifier);
  return internalWorkspaceNames.has(packageRoot) ? undefined : packageRoot;
}

export function assertExternalDeclaration(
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

export function importedPackageNames(source: string, path: string): Set<string> {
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

export async function readWorkspaceSources(directory: string, sourceDirectory = directory) {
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
