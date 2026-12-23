import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import editorManifest from '../components/editor/package.json';
import tokensManifest from '../components/tokens/package.json';
import {
  rejectionOf,
  throwingRejectionOf,
} from '../testing/testing/src/helpers/promise-outcome.ts';
import {
  copyBundledDependencies,
  isExampleDirectory,
  isTestArtifact,
} from './cinder-release-files.ts';
import {
  cinderPeerRange,
  editorEntries,
  emitLibrary,
  exportsMapTarget,
  importTargets,
  libraryImports,
  librarySideEffect,
  missingTargets,
  publishedSourcePath,
  releaseDependencyFields,
  releaseExportTarget,
  releaseWorkspaceDirectories,
  rewriteModuleSpecifiers,
  rewriteWorkspaceSpecifiers,
  sourceConditionViolations,
  stripTypeScript,
  vendoredCollisions,
  vendoredDeclarationPath,
  vendoredSourceExports,
  workspaceImportClosure,
  workspaceSpecifiersIn,
  type ExportTarget,
} from './cinder-release-library.ts';
import publishedSurfaces from './published-exports.json';

const scratches: string[] = [];

afterEach(async () => {
  await Promise.all(scratches.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function stage(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cinder-release-library-'));
  scratches.push(root);
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await Bun.write(join(root, path), contents);
  }
  return root;
}

test('the bundled package resolves locally first and falls back to the hoisted install', async () => {
  const root = await stage({
    'node_modules/@icons/core/index.js': 'export default "hoisted";',
    'node_modules/unrelated/index.js': 'export default "unused";',
    'family/node_modules/@icons/core/index.js': 'export default "workspace";',
  });
  for (const [workspace, expected] of [
    ['family', 'workspace'],
    ['other', 'hoisted'],
  ] as const) {
    const scratch = await stage({});
    await copyBundledDependencies(scratch, [join(root, workspace), root], ['@icons/core']);
    expect(await Bun.file(join(scratch, 'node_modules/@icons/core/index.js')).text()).toBe(
      `export default "${expected}";`,
    );
    // Bun records the real source path in emitted module comments. Resolving outside
    // the release directory would leak the build checkout into the tarball.
    const staged = join('node_modules', '@icons', 'core', 'index.js');
    expect(await realpath(join(scratch, staged))).toBe(join(await realpath(scratch), staged));
    expect(await Bun.file(join(scratch, 'node_modules/unrelated/index.js')).exists()).toBe(false);
  }
  const empty = await stage({});
  expect(
    await throwingRejectionOf(copyBundledDependencies(empty, [empty], ['@icons/core'])),
  ).toThrow('@icons/core');
});

describe('the Cinder a packed release accepts', () => {
  test('comes from the application alone, so a later minor installs no second copy', () => {
    const { dependencies, peerDependencies } = releaseDependencyFields({
      dependencies: new Map([
        ['@lostgradient/cinder', '0.36.0'],
        ['@lostgradient/markdown', '0.8.0'],
        ['esm-env', '^1.2.0'],
      ]),
      isPeer: (name) => name.startsWith('@lostgradient/'),
      svelte: '5.61.1',
    });
    expect(dependencies).toEqual({ '@lostgradient/markdown': '0.8.0', 'esm-env': '^1.2.0' });
    const { '@lostgradient/cinder': cinder = '', ...otherPeers } = peerDependencies;
    expect(otherPeers).toEqual({ svelte: '^5.61.1', '@lostgradient/markdown': '0.8.0' });
    expect(Bun.semver.satisfies('0.37.0', cinder)).toBe(true);
  });

  test.each([
    ['0.36.0', '0.35.3', false],
    ['0.36.0', '0.36.0', true],
    ['0.36.0', '0.40.2', true],
    ['0.36.0', '1.0.0', false],
    ['0.38.0-next.0', '0.38.0-next.0', true],
    ['0.38.0-next.0', '0.38.0', true],
    ['1.2.0', '1.3.0', true],
    ['1.2.0', '2.0.0', false],
  ])(
    'a package built against %s, installed beside %s, is accepted: %p',
    (built, beside, accepted) => {
      expect(Bun.semver.satisfies(beside, cinderPeerRange(built))).toBe(accepted);
    },
  );
});

describe('the exports map of a packed release', () => {
  test('resolves a source module to the library for a bundler and to the server build for Node', () => {
    expect(releaseExportTarget('./src/components/button/index.ts')).toEqual({
      types: './.types/src/components/button/index.d.ts',
      browser: './lib/components/button/index.js',
      svelte: './lib/components/button/index.js',
      default: './dist/components/button/index.js',
    });
    expect(releaseExportTarget('./src/tokens/runtime/index.ts')).toMatchObject({
      svelte: './lib/tokens/runtime/index.js',
    });
  });

  test('resolves a stylesheet to the library copy its own modules import and keeps a data file', () => {
    expect(releaseExportTarget('./src/styles/index.css')).toEqual({
      types: './dist/stylesheet.d.ts',
      default: './lib/styles/index.css',
    });
    expect(releaseExportTarget('./src/tokens/index.json')).toBe('./src/tokens/index.json');
    expect(releaseExportTarget('./.metadata/components.json')).toBe('./.metadata/components.json');
  });

  test('refuses a TypeScript module outside the source directory', () => {
    expect(() => releaseExportTarget('./scripts/build.ts')).toThrow('Expected a source module');
  });

  test('leaves no condition but types resolving to TypeScript', () => {
    const exports = new Map<string, ExportTarget>(
      [
        './src/index.ts',
        './src/panel/index.ts',
        './src/styles/index.css',
        './src/tokens/index.json',
        './.metadata/components.json',
      ].map((path) => [path, releaseExportTarget(path)]),
    );
    expect(sourceConditionViolations(exports)).toEqual([]);
  });

  test('names each condition that still resolves to TypeScript', () => {
    expect(
      sourceConditionViolations([
        [
          '.',
          {
            types: './.types/src/index.d.ts',
            browser: './src/index.ts',
            svelte: './src/index.svelte.ts',
            default: './dist/index.js',
          },
        ],
        ['./tokens', './src/tokens/registry.ts'],
      ]),
    ).toEqual([
      '. (browser): ./src/index.ts',
      '. (svelte): ./src/index.svelte.ts',
      './tokens (default): ./src/tokens/registry.ts',
    ]);
  });

  test('moves a side-effect module to the library and leaves a pattern alone', () => {
    expect(librarySideEffect('./src/index.ts')).toBe('./lib/index.js');
    expect(librarySideEffect('src/lib/components/*/index.ts')).toBe(
      'lib/lib/components/*/index.js',
    );
    expect(librarySideEffect('**/*.css')).toBe('**/*.css');
  });

  test('points a private import at the library, whatever its conditions', () => {
    expect(
      libraryImports({
        '#highlighter': {
          'explicit-code-highlighter': './src/lib/explicit.ts',
          default: './src/lib/default.ts',
        },
        '#plain': './src/plain.ts',
      }),
    ).toEqual({
      '#highlighter': {
        'explicit-code-highlighter': './lib/lib/explicit.js',
        default: './lib/lib/default.js',
      },
      '#plain': './lib/plain.js',
    });
  });

  test('refuses a private import that leaves the package or names TypeScript outside the source', () => {
    expect(() => libraryImports({ '#escape': './../outside/a.ts' })).toThrow(
      'Invalid import #escape',
    );
    expect(() => libraryImports({ '#bare': 'src/a.ts' })).toThrow('Invalid import #bare');
    expect(() => libraryImports({ '#nested': { default: '../a.js' } })).toThrow(
      'Invalid import #nested default',
    );
    expect(() => libraryImports({ '#script': './scripts/build.ts' })).toThrow(
      'Expected a source module for import #script',
    );
  });

  test('moves a private import of a stylesheet to its library copy', () => {
    expect(libraryImports({ '#styles': './src/a.css', '#metadata': './.metadata/a.json' })).toEqual(
      { '#styles': './lib/a.css', '#metadata': './.metadata/a.json' },
    );
  });

  test('lists each file a private import reaches, and names the ones the package lacks', async () => {
    const imports = libraryImports({
      '#highlighter': { 'explicit-code-highlighter': './src/a.ts', default: './src/b.ts' },
    });
    expect(importTargets(imports)).toEqual([
      ['#highlighter explicit-code-highlighter', './lib/a.js'],
      ['#highlighter default', './lib/b.js'],
    ]);
    const root = await stage({ 'lib/a.js': '' });
    expect(await missingTargets(root, importTargets(imports))).toEqual([
      '#highlighter default: ./lib/b.js',
    ]);
    expect(sourceConditionViolations(importTargets({ '#tsx': './lib/c.tsx' }))).toEqual([
      '#tsx (default): ./lib/c.tsx',
    ]);
  });
});

describe('the editor entries of a packed release', () => {
  test('the reference chip stylesheet resolves through the same Cinder entry in a workspace consumer', async () => {
    const editorStylesheet = join(
      import.meta.dir,
      '../components/editor/src/lib/components/markdown-editor/prosemirror.css',
    );
    const styles = workspaceSpecifiersIn(
      await Bun.file(editorStylesheet).text(),
      editorStylesheet,
      '@lostgradient/cinder',
    ).filter((specifier) => specifier.endsWith('/styles'));
    expect(styles).toHaveLength(1);
    const stylesheet = styles[0];
    if (stylesheet === undefined)
      throw new Error('MarkdownEditor must import its reference chip stylesheet');
    const resolved = Bun.resolveSync(stylesheet, dirname(editorStylesheet));
    expect(resolved).toEndWith('.css');
    const result = await Bun.build({ entrypoints: [editorStylesheet], target: 'browser' });
    expect(result.success).toBe(true);
    const stylesheets = await Promise.all(
      result.outputs
        .filter((output) => output.path.endsWith('.css'))
        .map((output) => output.text()),
    );
    const css = stylesheets.join('\n');
    expect(css).toMatch(/\.cinder-chip\s*\{/);
    expect(css).toMatch(/display:\s*inline-flex/);
    expect(css).toMatch(/\.ProseMirror\s*\{/);
  });

  const oldShape = {
    '.': { types: './dist/index.d.ts', bun: './src/lib/index.ts', svelte: './src/lib/index.ts' },
    './package.json': './package.json',
    './anchoring': { types: './dist/anchoring.d.ts', svelte: './src/lib/anchoring.ts' },
    './review-editor/styles': {
      types: './dist/components/review-editor/review-editor.css.d.ts',
      default: './dist/components/review-editor/review-editor.css',
    },
  };
  // What a hand update of the published snapshot to a packed map would hold.
  const newShape = {
    '.': { types: './.types/src/index.d.ts', svelte: './lib/index.js', default: './dist/index.js' },
    './package.json': './package.json',
    './anchoring': {
      types: './.types/src/lib/anchoring.d.ts',
      browser: './lib/lib/anchoring.js',
      svelte: './lib/lib/anchoring.js',
      default: './dist/lib/anchoring.js',
    },
    './review-editor/styles': {
      types: './dist/stylesheet.d.ts',
      default: './lib/lib/components/review-editor/review-editor.css',
    },
  };

  test('derives the same workspace source from the earlier and the packed shape', () => {
    const expected: [string, string][] = [
      ['.', './src/index.ts'],
      ['./anchoring', './src/lib/anchoring.ts'],
      ['./review-editor/styles', './src/lib/components/review-editor/review-editor.css'],
    ];
    expect([...editorEntries(oldShape)]).toEqual(expected);
    expect([...editorEntries(newShape)]).toEqual(expected);
  });

  test('names the workspace source of a packed target', () => {
    expect(publishedSourcePath('./lib/lib/a.svelte.js')).toBe('./src/lib/a.svelte.ts');
    expect(publishedSourcePath('./src/lib/a.ts')).toBe('./src/lib/a.ts');
  });

  test('adds the current composer API to the released entries without requiring a published snapshot update', () => {
    const published = publishedSurfaces.packages['@lostgradient/editor'].exports;
    const entries = editorEntries(published, editorManifest.exports);
    // The published snapshot remains release history; the workspace declares the new API.
    expect(entries.get('./composer')).toBe('./src/lib/editor/composer.ts');
    expect([...entries.keys()]).toEqual(
      expect.arrayContaining([...editorEntries(published).keys()]),
    );
    expect(releaseExportTarget(entries.get('./composer')!)).toEqual({
      types: './.types/src/lib/editor/composer.d.ts',
      browser: './lib/lib/editor/composer.js',
      svelte: './lib/lib/editor/composer.js',
      default: './dist/lib/editor/composer.js',
    });
    expect(entries.has('./manifest')).toBe(false);
    expect(entries.has('./*/schema')).toBe(false);
  });
});

describe('the sources a packed release leaves out', () => {
  test('omits Svelte test harnesses and declarations while preserving public fixtures', () => {
    for (const path of [
      'src/lib/markdown-editor-bindable-harness.svelte',
      'src/lib/markdown-editor-reactive-props-harness.svelte.ts',
      '.types/src/lib/markdown-editor-onewaysync-harness.svelte.d.ts',
      'src/components/_tree-test-harness.svelte',
      'src/lib/__fixtures__/editor.svelte',
      'src/lib/editor.test-support.ts',
      'src/lib/example-test-helper.ts',
      '.types/src/lib/diff-controller-test-helpers.svelte.d.ts',
      'src/lib/session/persistence-test-support.ts',
    ]) {
      expect(isTestArtifact(path), path).toBe(true);
    }
    for (const path of [
      'src/lib/fixtures.ts',
      'src/lib/harness-controls.svelte',
      '.types/src/lib/editor.svelte.d.ts',
    ]) {
      expect(isTestArtifact(path), path).toBe(false);
    }
  });

  test('leaves out a documentation example directory and its files, not a name that contains one', () => {
    expect(isExampleDirectory('src/components/card/examples')).toBe(true);
    expect(isExampleDirectory('src/components/card/examples/basic.example.svelte')).toBe(true);
    expect(isExampleDirectory('src/components/card/card.examples.json')).toBe(false);
    expect(isExampleDirectory('src/components/card/card.svelte')).toBe(false);
  });
});

describe('the library of a packed release', () => {
  test('names the JavaScript a relative import becomes', async () => {
    const root = await stage({ 'a.ts': '', 'b/index.ts': '', 'c.svelte.ts': '' });
    const importer = join(root, 'importer.ts');
    const code = [
      "import { a } from './a.ts';",
      "import { b } from './b';",
      "import { c } from './c.svelte.ts';",
      "export { d } from './a';",
      "import Widget from './widget.svelte';",
      "import '@lostgradient/markdown';",
      "export const lazy = () => import('./a.ts');",
    ].join('\n');
    expect(rewriteModuleSpecifiers(code, importer)).toBe(
      [
        "import { a } from './a.js';",
        "import { b } from './b/index.js';",
        "import { c } from './c.svelte.js';",
        "export { d } from './a.js';",
        "import Widget from './widget.svelte';",
        "import '@lostgradient/markdown';",
        "export const lazy = () => import('./a.js');",
      ].join('\n'),
    );
  });

  test('keeps an import used only in markup and removes a type', () => {
    const output = stripTypeScript(
      "import type { Props } from './props.ts';\nimport { helper } from './helper.ts';\nexport const value: number = helper();\nexport type Alias = Props;\n",
      '/virtual/module.ts',
    );
    expect(output).toContain('./helper.js');
    expect(output).not.toContain('Props');
    expect(output).not.toContain(': number');
  });

  test('emits JavaScript, components as authored, and every other file unchanged', async () => {
    const root = await stage({
      'src/index.ts':
        "export { default as Widget } from './widget.svelte';\nexport { counter } from './counter.svelte.ts';\nimport './widget.css';\n",
      'src/counter.svelte.ts':
        'export function counter(start: number): { value: number } {\n  let value = $state(start);\n  return { get value() { return value; } };\n}\n',
      'src/widget.svelte':
        '<script lang="ts">\n  import { counter } from \'./counter.svelte.ts\';\n  let { label }: { label: string } = $props();\n  const state = counter(1);\n</script>\n\n<button>{label as string}{state.value}</button>\n',
      'src/widget.css': '.widget { color: red; }\n',
      'src/data.json': '{"a":1}\n',
      'src/types.d.ts': 'export type T = string;\n',
    });
    await emitLibrary(join(root, 'src'), join(root, 'lib'));

    const index = await Bun.file(join(root, 'lib/index.js')).text();
    expect(index).toMatch(/['"]\.\/widget\.svelte['"]/);
    expect(index).toMatch(/['"]\.\/counter\.svelte\.js['"]/);
    expect(await Bun.file(join(root, 'lib/counter.svelte.js')).text()).not.toContain('number');
    const component = await Bun.file(join(root, 'lib/widget.svelte')).text();
    expect(component).toContain('lang="ts"');
    expect(component).toContain('./counter.svelte.js');
    expect(await Bun.file(join(root, 'lib/widget.css')).text()).toBe('.widget { color: red; }\n');
    expect(await Bun.file(join(root, 'lib/data.json')).text()).toBe('{"a":1}\n');
    expect(await Bun.file(join(root, 'lib/index.ts')).exists()).toBe(false);
    expect(await Bun.file(join(root, 'lib/types.d.ts')).exists()).toBe(false);
  });

  test('refuses a component the Svelte compiler cannot read', async () => {
    const root = await stage({ 'src/broken.svelte': '<script>let = ;</script>\n<p>{</p>\n' });
    expect(await rejectionOf(emitLibrary(join(root, 'src'), join(root, 'lib')))).toBeInstanceOf(
      Error,
    );
  });
});

describe('releaseWorkspaceDirectories', () => {
  test('each release package packs the directory that holds its own package.json', async () => {
    for (const [name, directory] of Object.entries(releaseWorkspaceDirectories)) {
      const manifest = (await Bun.file(
        join(import.meta.dir, '..', directory, 'package.json'),
      ).json()) as { name: string };
      expect(manifest.name).toBe(`@lostgradient/${name}`);
    }
  });
});

describe('the workspace specifiers a release vendors', () => {
  test('keeps the private token generator out of vendored release exports', () => {
    const workspace = {
      ...tokensManifest.exports,
      './tooling/generate-artifacts': './scripts/tokens/generate-artifacts.ts',
      './tooling/generated-outputs': './scripts/tokens/generated-outputs.ts',
      './tooling/load-corpus': './scripts/tokens/generate.ts',
    };
    const exports = vendoredSourceExports(workspace);
    expect(exports['./runtime']).toBe(tokensManifest.exports['./runtime']);
    expect(exports['./tooling/generate-artifacts']).toBeUndefined();
    expect(exports['./tooling/generated-outputs']).toBeUndefined();
    expect(exports['./tooling/load-corpus']).toBeUndefined();
  });
  const exports = {
    '.': './src/index.ts',
    './runtime': './src/tokens/runtime/index.ts',
    './tokens.css': './src/styles/tokens.css',
    './sets/*': './src/tokens/sets/*.tokens.json',
  };

  test('rewrites conditional workspace imports relative to the staged declaration tree', () => {
    const source = './src/tokens/registry.generated.ts';
    const targets = vendoredSourceExports({
      './registry': {
        types: './.types/src/tokens/registry.generated.d.ts',
        svelte: source,
        default: source,
      },
    });
    expect(
      rewriteWorkspaceSpecifiers({
        text: "export * from '@lostgradient/tokens/registry';",
        packageName: '@lostgradient/tokens',
        file: '/stage/.types/src/index.d.ts',
        targetRoot: '/stage/.types/src',
        exports: targets,
      }),
    ).toBe("export * from './tokens/registry.generated.ts';");
  });

  test('maps a subpath to its target, exactly or through a pattern, and nothing else', () => {
    expect(exportsMapTarget(exports, './runtime')).toBe('./src/tokens/runtime/index.ts');
    expect(exportsMapTarget(exports, './sets/colors')).toBe('./src/tokens/sets/colors.tokens.json');
    expect(exportsMapTarget(exports, './themes/dark')).toBeUndefined();
    expect(exportsMapTarget(exports, './toString')).toBeUndefined();
  });

  test('rewrites an import, a re-export, a stylesheet import and a JSON import to relative paths', () => {
    const file = '/stage/src/styles/index.css';
    const text = [
      "@import '@lostgradient/tokens/tokens.css' layer(cinder.tokens);",
      "export * from '@lostgradient/tokens/runtime';",
      'export { default as colors } from "@lostgradient/tokens/sets/colors" with { type: "json" };',
      "import '@lostgradient/other/runtime';",
    ].join('\n');
    expect(
      rewriteWorkspaceSpecifiers({
        text,
        file,
        packageName: '@lostgradient/tokens',
        exports,
        targetRoot: '/stage/src',
      }),
    ).toBe(
      [
        "@import './tokens.css' layer(cinder.tokens);",
        "export * from '../tokens/runtime/index.ts';",
        'export { default as colors } from "../tokens/sets/colors.tokens.json" with { type: "json" };',
        "import '@lostgradient/other/runtime';",
      ].join('\n'),
    );
  });

  test('points a declaration at the declarations tree and refuses a specifier the package lacks', () => {
    expect(
      rewriteWorkspaceSpecifiers({
        text: "export * from '@lostgradient/tokens';",
        file: '/stage/.types/src/token-runtime.d.ts',
        packageName: '@lostgradient/tokens',
        exports,
        targetRoot: '/stage/.types/src',
      }),
    ).toBe("export * from './index.ts';");
    expect(() =>
      rewriteWorkspaceSpecifiers({
        text: "import '@lostgradient/tokens/missing';",
        file: '/stage/src/a.ts',
        packageName: '@lostgradient/tokens',
        exports,
        targetRoot: '/stage/src',
      }),
    ).toThrow('does not export');
  });
});

describe('the workspace closure a release vendors', () => {
  const exports = { './utilities/*': './src/utilities/*', './*.css': './src/styles/*.css' };
  const packageName = '@lostgradient/foundation';

  test('follows relative imports and ignores an import that only a comment or string shows', async () => {
    const directory = await stage({
      'src/utilities/a.ts': [
        '/** @example import { b } from "../missing/b.ts"; */',
        "import { b } from './b.ts';",
        "import { sibling } from '@lostgradient/foundation/utilities/c.ts';",
        "import { onDestroy } from 'svelte';",
        'export const note = "import x from \'./nope.ts\'";',
        'export { b, sibling, onDestroy };',
      ].join('\n'),
      'src/utilities/b.ts': "import 'esm-env';\nimport type { T } from '../_internal/t.ts';\n",
      'src/_internal/t.ts': 'export type T = string;\n',
      'src/utilities/c.ts': "export const sibling = await import('./d.svelte.ts');\n",
      'src/utilities/d.svelte.ts': 'export const d = $state(1);\n',
      'src/utilities/unused.ts': 'export {};\n',
    });
    const closure = workspaceImportClosure({
      packageName,
      exports,
      directory,
      seeds: [`${packageName}/utilities/a.ts`],
    });
    expect(closure.files).toEqual([
      'src/_internal/t.ts',
      'src/utilities/a.ts',
      'src/utilities/b.ts',
      'src/utilities/c.ts',
      'src/utilities/d.svelte.ts',
    ]);
    expect(closure.packages).toEqual(['esm-env', 'svelte']);
  });

  test('reads a component through its script and a stylesheet through its @import rules', async () => {
    const directory = await stage({
      'src/utilities/panel.svelte':
        '<script lang="ts">\n  import { x } from "./x.ts";\n</script>\n<!-- import y from "./y.ts" -->\n<p>{x}</p>\n',
      'src/utilities/x.ts': "import '../styles/base.css';\nexport const x = 1;\n",
      'src/styles/base.css': "/* @import './gone.css'; */\n@import './layer.css';\n",
      'src/styles/layer.css': 'p { color: red; }\n',
    });
    const closure = workspaceImportClosure({
      packageName,
      exports,
      directory,
      seeds: [`${packageName}/utilities/panel.svelte`],
    });
    expect(closure.files).toEqual([
      'src/styles/base.css',
      'src/styles/layer.css',
      'src/utilities/panel.svelte',
      'src/utilities/x.ts',
    ]);
  });

  test('refuses a specifier the workspace does not export, a missing file and a path outside its source', async () => {
    const directory = await stage({
      'src/utilities/a.ts': "import '../../outside.ts';\n",
      'src/utilities/b.ts': "import './absent.ts';\n",
    });
    const closure = (seed: string) =>
      workspaceImportClosure({ packageName, exports, directory, seeds: [seed] });
    expect(() => closure(`${packageName}/nowhere`)).toThrow('does not export');
    expect(() => closure(`${packageName}/utilities/a.ts`)).toThrow('leaves');
    expect(() => closure(`${packageName}/utilities/b.ts`)).toThrow('is not in');
  });

  test('finds the workspace specifiers of a file and the declarations of a vendored source', () => {
    expect(
      workspaceSpecifiersIn(
        "import { a } from '@lostgradient/foundation/utilities/a.ts';\nimport b from 'svelte';\nexport * from '@lostgradient/foundation-other';\n",
        'src/file.ts',
        packageName,
      ),
    ).toEqual(['@lostgradient/foundation/utilities/a.ts']);
    expect(vendoredDeclarationPath('src/utilities/a.ts')).toBe('.types/src/utilities/a.d.ts');
    expect(vendoredDeclarationPath('src/utilities/a.svelte.ts')).toBe(
      '.types/src/utilities/a.svelte.d.ts',
    );
    expect(vendoredDeclarationPath('src/utilities/a.svelte')).toBe(
      '.types/src/utilities/a.svelte.d.ts',
    );
    expect(vendoredDeclarationPath('src/styles/a.css')).toBeUndefined();
  });
});

describe('the files a vendored workspace would overwrite', () => {
  test('names each file the stage already holds, except one the release replaces on purpose', () => {
    const staged = new Set(['src/index.ts', 'src/tokens/a.ts', 'src/own.ts']);
    const vendored = ['src/index.ts', 'src/tokens/a.ts', 'src/tokens/b.ts'];
    expect(vendoredCollisions(vendored, (path) => staged.has(path))).toEqual([
      'src/index.ts',
      'src/tokens/a.ts',
    ]);
    expect(vendoredCollisions(vendored, (path) => staged.has(path), ['src/tokens/a.ts'])).toEqual([
      'src/index.ts',
    ]);
  });
});
