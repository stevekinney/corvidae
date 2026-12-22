import { plugin } from 'bun';
import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import * as svelteCompiler from 'svelte/compiler';

import { throwingRejectionOf } from './helpers/promise-outcome.ts';
import { sveltePlugin, type SvelteCompilerPluginOptions } from './svelte-plugin.ts';
import { createTemporaryDirectory, removeTemporaryPath } from './temporary-path.ts';

// A pass-through spy on the compiler's `parse`, so a test can count how many times the
// plugin parses a component beyond the parse `compile` performs internally. The real
// functions are captured before the mock replaces the module's live bindings, because
// calling through the namespace afterward would recurse into the spy. Module mocks
// persist for the process, so the spy counts only while a test resets the counter.
const realCompiler = { ...svelteCompiler };
let parseCallCount = 0;
mock.module('svelte/compiler', () => ({
  ...realCompiler,
  parse: (...parseArguments: Parameters<typeof svelteCompiler.parse>) => {
    parseCallCount += 1;
    return realCompiler.parse(...parseArguments);
  },
}));

const fixtureDirectory = `${import.meta.dir}/fixtures`;
const temporaryDirectory = createTemporaryDirectory('svelte-plugin-test');

type LoadHandler = (input: { path: string }) => Promise<{ contents: string; loader: string }>;

/** Registers the plugin on a stub builder and returns the loader for `path`. */
function loaderFor(options: SvelteCompilerPluginOptions, path: string): LoadHandler {
  const handlers: { filter: RegExp; handler: LoadHandler }[] = [];
  sveltePlugin(options).setup({
    config: { target: 'bun' },
    onLoad(constraints: { filter: RegExp }, handler: LoadHandler) {
      handlers.push({ filter: constraints.filter, handler });
    },
    onResolve() {},
  } as unknown as Parameters<ReturnType<typeof sveltePlugin>['setup']>[0]);
  const match = handlers.find(({ filter }) => filter.test(path));
  if (match === undefined) throw new Error(`no loader registered for ${path}`);
  return match.handler;
}

async function writeSource(name: string, source: string): Promise<string> {
  const path = `${temporaryDirectory}/${name}`;
  await Bun.write(path, source);
  return path;
}

beforeAll(async () => {
  await plugin(sveltePlugin({ generate: 'client' }));
});

afterAll(() => {
  removeTemporaryPath(temporaryDirectory);
});

describe('sveltePlugin', () => {
  test('does not parse a component a second time when no style-block policy is configured', async () => {
    const path = await writeSource(
      'library.svelte',
      '<p>Library component</p><style>p { color: red; }</style>',
    );

    parseCallCount = 0;
    await loaderFor({ generate: 'server' }, path)({ path });

    expect(parseCallCount).toBe(0);
  });

  test('still parses to enforce the style-block policy when one is configured', async () => {
    const path = await writeSource(
      'fixture.svelte',
      '<p>Fixture</p><style>p { color: red; }</style>',
    );

    parseCallCount = 0;
    expect(
      await throwingRejectionOf(
        loaderFor({ generate: 'server', allowStyleBlock: () => false }, path)({ path }),
      ),
    ).toThrow(`<style> block in ${path} is not allowed`);
    expect(parseCallCount).toBe(1);
  });

  test('does not parse a component that cannot hold a style block, even with a policy', async () => {
    const path = await writeSource('plain.svelte', '<p>No styles</p>');

    parseCallCount = 0;
    await loaderFor({ generate: 'server', allowStyleBlock: () => false }, path)({ path });

    expect(parseCallCount).toBe(0);
  });

  test('explicit build mode controls component diagnostics independently of the host process', async () => {
    const path = `${fixtureDirectory}/svelte-plugin-component.svelte`;
    const development = await loaderFor({ generate: 'client', development: true }, path)({ path });
    const production = await loaderFor({ generate: 'client', development: false }, path)({ path });

    expect(development.contents).toContain('check_target');
    expect(production.contents).not.toContain('check_target');
    expect(production.contents).not.toContain('mark_module_start');
  });

  test('explicit build mode also controls rune-module diagnostics', async () => {
    const path = await writeSource(
      'counter.svelte.ts',
      'export class Counter { count = $state(0); }',
    );
    const development = await loaderFor({ generate: 'client', development: true }, path)({ path });
    const production = await loaderFor({ generate: 'client', development: false }, path)({ path });

    expect(development.contents).toContain('$.tag');
    expect(production.contents).not.toContain('$.tag');
  });

  test('injects styles into the script only when asked to', async () => {
    const path = await writeSource(
      'styled.svelte',
      '<p>Styled</p><style>p { color: tomato; }</style>',
    );
    const injected = await loaderFor({ generate: 'client', injectCss: true }, path)({ path });
    const omitted = await loaderFor({ generate: 'client' }, path)({ path });

    expect(injected.contents).toContain('tomato');
    expect(omitted.contents).not.toContain('tomato');
  });

  test('uses the calling workspace root for matching client and server CSS scopes', async () => {
    const source = '<p>Styled</p><style>p { color: tomato; }</style>';
    // A standalone consumer fixture can live outside the repository and the server helper's cwd.
    const path = await writeSource('workspace-scope.svelte', source);
    const otherPath = await writeSource('other-workspace-scope.svelte', source);
    const expected = realCompiler.compile(source, {
      filename: path,
      rootDir: temporaryDirectory,
      generate: 'client',
    });
    const client = await loaderFor(
      { generate: 'client', rootDir: temporaryDirectory },
      path,
    )({ path });
    const server = await loaderFor(
      { generate: 'server', rootDir: temporaryDirectory },
      path,
    )({ path });
    const other = await loaderFor(
      { generate: 'server', rootDir: temporaryDirectory },
      otherPath,
    )({ path: otherPath });
    const defaultExpected = realCompiler.compile(source, { filename: path, generate: 'server' });
    const defaultServer = await loaderFor({ generate: 'server' }, path)({ path });
    const expectedScope = /["'](svelte-[a-z0-9]+)["']/.exec(expected.js.code)?.[1];
    const clientScope = /["'](svelte-[a-z0-9]+)["']/.exec(client.contents)?.[1];
    const serverScope = /["'](svelte-[a-z0-9]+)["']/.exec(server.contents)?.[1];
    const otherScope = /["'](svelte-[a-z0-9]+)["']/.exec(other.contents)?.[1];
    expect(expectedScope).toBeDefined();
    expect(clientScope).toBe(expectedScope);
    expect(serverScope).toBe(expectedScope);
    expect(otherScope).toBeDefined();
    expect(otherScope).not.toBe(expectedScope);
    expect(/["'](svelte-[a-z0-9]+)["']/.exec(defaultServer.contents)?.[1]).toBe(
      /["'](svelte-[a-z0-9]+)["']/.exec(defaultExpected.js.code)?.[1],
    );
  });

  test('passes the compiled filename the caller chose', async () => {
    const path = await writeSource('renamed.svelte', '<p>Renamed</p>');
    const result = await loaderFor(
      { generate: 'client', development: true, filename: () => '/published/renamed.svelte' },
      path,
    )({ path });

    expect(result.contents).toContain('/published/renamed.svelte');
  });

  test('transforms server component output and leaves client output alone', async () => {
    const path = await writeSource('transformed.svelte', '<p>Transformed</p>');
    const transformServerOutput = ({ code }: { code: string }) => `${code}\n/* server-marker */`;
    const server = await loaderFor({ generate: 'server', transformServerOutput }, path)({ path });
    const client = await loaderFor({ generate: 'client', transformServerOutput }, path)({ path });

    expect(server.contents).toContain('server-marker');
    expect(client.contents).not.toContain('server-marker');
  });

  test('executes a real Svelte component through Bun dynamic import', async () => {
    const module = await import('./fixtures/svelte-plugin-component.svelte');
    expect(typeof module.default).toBe('function');
  });

  test('executes a real rune module through Bun dynamic import', async () => {
    const module = await import('./fixtures/svelte-plugin-counter.svelte.ts');
    const counter = new module.Counter();

    counter.increment();

    expect(counter.count).toBe(1);
  });

  test('compiles a real Svelte component for server output', async () => {
    const path = `${fixtureDirectory}/svelte-plugin-component.svelte`;
    const result = await loaderFor({ generate: 'server' }, path)({ path });

    expect(result.loader).toBe('js');
    expect(result.contents).toContain('export default');
  });
});
