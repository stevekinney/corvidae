/**
 * The shell unit tests run against synthetic component sources (COR-2086): a shell test that
 * imports or names a real package's source would grow with that package's real inventory and
 * break when a family moves out of it, so this guard fails it.
 *
 * The names a real source can be reached by are read from `COMPONENT_SOURCES` itself, so a
 * package added to the playground, or a family core gains, is covered with no list kept here.
 */

import { describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import ts from 'typescript';

import { COMPONENT_SOURCES } from '../src/component-sources.ts';
import { REAL_ASSET_TEST_FILES, SHELL_TEST_FILES } from './run-tests.ts';

const PLAYGROUND_ROOT = join(import.meta.dirname, '..');
const REPOSITORY_ROOT = join(PLAYGROUND_ROOT, '..', '..');

/** The exported constants and the module that hand out the real sources. */
const REAL_SOURCE_BINDINGS = new Set([
  'CINDER_COMPONENT_SOURCE',
  'CHAT_COMPONENT_SOURCE',
  'EDITOR_COMPONENT_SOURCE',
  'COMPONENT_SOURCES',
]);

/** The discovery functions that read whichever sources are in force, which default to the real ones. */
const SOURCE_READING_DISCOVERY = new Set([
  'discoverAll',
  'discoverComponents',
  'discoverComponentDefinitions',
  'discoverExamples',
  'discoverSidebarComponents',
]);

/** What substitutes the synthetic sources for the real ones before discovery runs. */
const SYNTHETIC_OVERRIDES = new Set(['useSyntheticSources', 'overrideComponentSources']);

/** The synthetic sources' own module, the one place that may spell out a package layout. */
const SYNTHETIC_SUPPORT_MODULE = 'synthetic-component-sources.test-support.ts';

/** What names a real package: its package name and its repository-relative source directories. */
function realSourceNames(): string[] {
  const names = new Set<string>();
  for (const source of COMPONENT_SOURCES) {
    names.add(source.packageName);
    names.add(relative(REPOSITORY_ROOT, source.packageRoot).split('\\').join('/'));
    for (const root of source.componentRoots()) {
      names.add(relative(REPOSITORY_ROOT, root).split('\\').join('/'));
    }
  }
  return [...names].filter((name) => name !== '');
}

/**
 * Whether `text` names `name` as a whole path or package name: not as the tail of a longer name,
 * so the route `/package-components/editor/` does not name the directory `components/editor`.
 */
function namesPackage(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, 'u').test(text);
}

/** Every way `source` imports or names a real package's source, as readable descriptions. */
export function realSourceReferences(path: string, source: string): string[] {
  const names = realSourceNames();
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const references: string[] = [];

  function visit(node: ts.Node): void {
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;
      if (REAL_SOURCE_BINDINGS.has(imported)) references.push(`imports ${imported}`);
    }
    if (ts.isIdentifier(node) && REAL_SOURCE_BINDINGS.has(node.text)) {
      references.push(`names ${node.text}`);
    }
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const text = node.text;
      const hit = names.find((name) => namesPackage(text, name));
      if (hit !== undefined) references.push(`names ${hit}`);
    }
    if (ts.isCallExpression(node)) {
      // A path built from segments, `join(root, 'components', 'core')`, names a directory no
      // single literal spells out: join each run of adjacent literal arguments.
      let run: string[] = [];
      const flush = (): void => {
        const joined = run.join('/');
        const hit = run.length > 1 ? names.find((name) => namesPackage(joined, name)) : undefined;
        if (hit !== undefined) references.push(`names ${hit}`);
        run = [];
      };
      for (const argument of node.arguments) {
        if (ts.isStringLiteralLike(argument)) run.push(argument.text);
        else flush();
      }
      flush();
      const callee = ts.isIdentifier(node.expression) ? node.expression.text : undefined;
      if (callee !== undefined && SOURCE_READING_DISCOVERY.has(callee)) calledDiscovery.add(callee);
    }
    if (ts.isIdentifier(node) && SYNTHETIC_OVERRIDES.has(node.text)) overridesSources = true;
    ts.forEachChild(node, visit);
  }
  const calledDiscovery = new Set<string>();
  let overridesSources = false;
  visit(sourceFile);
  if (!overridesSources) {
    for (const callee of calledDiscovery) {
      references.push(`calls ${callee}() without substituting synthetic sources`);
    }
  }
  return [...new Set(references)];
}

/** The relative imports of a test that are test-support modules, other than the synthetic one. */
function supportModulesOf(path: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const modules: string[] = [];
  sourceFile.forEachChild((node) => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return;
    const specifier = node.moduleSpecifier.text;
    if (!specifier.startsWith('.') || !specifier.endsWith('.test-support.ts')) return;
    if (specifier.endsWith(SYNTHETIC_SUPPORT_MODULE)) return;
    modules.push(join(dirname(join(PLAYGROUND_ROOT, path)), specifier));
  });
  return modules;
}

describe('shell tests use synthetic component sources', () => {
  it('derives the real source names from the packages the playground documents', () => {
    const names = realSourceNames();
    expect(names).toContain('@lostgradient/cinder');
    expect(names).toContain('@lostgradient/chat');
    expect(names).toContain('@lostgradient/editor');
    expect(names).toContain('components/core');
  });

  it('detects a shell test that imports or names a real source', () => {
    expect(
      realSourceReferences(
        'src/example.test.ts',
        `import { CINDER_COMPONENT_SOURCE } from './component-sources.ts';\nconst a = CINDER_COMPONENT_SOURCE;`,
      ),
    ).toEqual(['imports CINDER_COMPONENT_SOURCE', 'names CINDER_COMPONENT_SOURCE']);
    expect(realSourceReferences('src/example.test.ts', `const a = '@lostgradient/chat';`)).toEqual([
      'names @lostgradient/chat',
    ]);
    expect(
      realSourceReferences('src/example.test.ts', 'const a = `components/core/src/${name}`;'),
    ).toEqual(['names components/core']);
    expect(
      realSourceReferences('src/example.test.ts', 'const a = `${root}/components/core`;'),
    ).toEqual(['names components/core']);
    expect(
      realSourceReferences('src/example.test.ts', `const a = join(root, 'components', 'core');`),
    ).toEqual(['names components/core']);
    expect(
      realSourceReferences('src/example.test.ts', `const a = join(root, 'components', 'extra');`),
    ).toEqual([]);
    expect(
      realSourceReferences('src/example.test.ts', `const all = await discoverComponents();`),
    ).toEqual(['calls discoverComponents() without substituting synthetic sources']);
    expect(
      realSourceReferences(
        'src/example.test.ts',
        `const used = await useSyntheticSources();\nconst all = await discoverComponents();`,
      ),
    ).toEqual([]);
    expect(
      realSourceReferences('src/example.test.ts', `import { x } from '@lostgradient/testing';`),
    ).toEqual([]);
    expect(
      realSourceReferences('src/example.test.ts', `const a = '/package-components/editor/x.css';`),
    ).toEqual([]);
  });

  for (const path of SHELL_TEST_FILES) {
    it(`${path} imports and names no real package's source`, async () => {
      const source = await Bun.file(join(PLAYGROUND_ROOT, path)).text();
      const references = realSourceReferences(path, source);
      for (const support of supportModulesOf(path, source)) {
        const supportPath = relative(PLAYGROUND_ROOT, support);
        references.push(
          ...realSourceReferences(supportPath, await Bun.file(support).text()).map(
            (reference) => `${supportPath} ${reference}`,
          ),
        );
      }
      expect(references).toEqual([]);
    });
  }

  it('names the tests that intentionally read real assets, and each exists', () => {
    for (const [path, reason] of Object.entries(REAL_ASSET_TEST_FILES)) {
      expect(existsSync(join(PLAYGROUND_ROOT, path)), `${path} is listed but missing`).toBe(true);
      expect(reason.length).toBeGreaterThan(0);
      expect(SHELL_TEST_FILES as readonly string[]).not.toContain(path);
    }
  });

  it('lists only shell tests that exist', () => {
    for (const path of SHELL_TEST_FILES) {
      expect(existsSync(join(PLAYGROUND_ROOT, path)), `${path} is missing`).toBe(true);
    }
  });
});
