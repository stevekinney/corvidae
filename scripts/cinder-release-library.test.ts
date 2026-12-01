import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { rejectionOf } from '../testing/testing/src/helpers/promise-outcome.ts';
import {
  emitLibrary,
  libraryImports,
  librarySideEffect,
  releaseExportTarget,
  rewriteModuleSpecifiers,
  sourceConditionViolations,
  stripTypeScript,
  type ExportTarget,
} from './cinder-release-library.ts';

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

  test('keeps a stylesheet and a data file as themselves', () => {
    expect(releaseExportTarget('./src/styles/index.css')).toEqual({
      types: './dist/stylesheet.d.ts',
      default: './src/styles/index.css',
    });
    expect(releaseExportTarget('./src/tokens/index.json')).toBe('./src/tokens/index.json');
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
