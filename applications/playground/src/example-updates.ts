import { createSveltePlugin } from '@lostgradient/velveteen/compiler';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exampleImports } from './example-facades.ts';
import { repositoryRelativePath } from './playground-paths.ts';

type FacadeOutputs = {
  browser: Map<string, Map<string, string>>;
  server: Map<string, Map<string, string>>;
};
type Change = { key: string; path: string; source: string };
type Version = {
  id: string;
  key: string;
  path: string;
  source: string;
  browser: string;
  serverFile: string;
};

function importSignature(source: string): string | undefined {
  const imports = exampleImports(source);
  if (!imports) return undefined;
  return JSON.stringify(
    [...imports]
      .map(([specifier, entry]) => [
        specifier,
        [...entry.names].toSorted(),
        entry.namespace,
        entry.defaultExport,
      ])
      .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

/** Compile replacements against the same target-specific modules as the published graph. */
export function createExampleUpdates(options: {
  directory: string;
  generationDirectory: string;
  sources: Map<string, string>;
  facades: FacadeOutputs | undefined;
}) {
  let current = new Map<string, Version>();
  let previous = new Map<string, Version>();

  function versions(): Record<string, string> {
    return Object.fromEntries([...current].map(([key, version]) => [key, version.id]));
  }

  function asset(path: string): Response | undefined {
    const id = /^\/_assets\/live-examples\/([a-f0-9]{32})\.js$/.exec(path)?.[1];
    if (!id) return undefined;
    const version = [...current.values(), ...previous.values()].find((entry) => entry.id === id);
    return version
      ? new Response(version.browser, {
          headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'cache-control': 'public, max-age=31536000, immutable',
          },
        })
      : undefined;
  }

  async function stage(changes: readonly Change[]) {
    if (!options.facades || changes.length === 0) return undefined;
    const compiled: Version[] = [];
    let completed = false;
    try {
      for (const change of changes) {
        const original = options.sources.get(change.path);
        const originalImports = original === undefined ? undefined : importSignature(original);
        if (originalImports === undefined || originalImports !== importSignature(change.source))
          return undefined;
        const output: Partial<Record<'browser' | 'server', string>> = {};
        for (const target of ['browser', 'server'] as const) {
          const facades = options.facades[target].get(change.path);
          if (!facades) return undefined;
          let unsupported = false;
          const resolver: Bun.BunPlugin = {
            name: 'example-update-facades',
            setup(build) {
              build.onResolve({ filter: /.*/ }, (args) => {
                if (args.importer !== change.path) return undefined;
                const facade = facades.get(args.path);
                if (!facade) {
                  unsupported = true;
                  return { path: args.path, external: true };
                }
                const path =
                  target === 'browser'
                    ? `/_assets/${facade}`
                    : pathToFileURL(join(options.generationDirectory, 'server', facade)).href;
                return { path, external: true };
              });
            },
          };
          const result = await Bun.build({
            entrypoints: [change.path],
            target: target === 'browser' ? 'browser' : 'bun',
            conditions:
              target === 'browser'
                ? ['browser', 'svelte', 'development']
                : ['bun', 'svelte', 'development'],
            env: 'disable',
            define: { 'process.env.NODE_ENV': '"development"' },
            sourcemap: 'none',
            plugins: [
              resolver,
              createSveltePlugin({
                target: target === 'browser' ? 'client' : 'server',
                development: true,
                css: 'injected',
                filename: repositoryRelativePath,
                sourceOverrides: new Map([[change.path, change.source]]),
              }),
            ],
          });
          if (unsupported) return undefined;
          if (!result.success || result.logs.length)
            throw new AggregateError(result.logs, 'Example update failed');
          if (result.outputs.length !== 1 || result.outputs[0]?.kind !== 'entry-point')
            return undefined;
          output[target] = await result.outputs[0].text();
        }
        if (!output.browser || !output.server) return undefined;
        const id = randomUUID().replaceAll('-', '');
        const serverFile = join(options.directory, `${id}.js`);
        await mkdir(options.directory, { recursive: true });
        compiled.push({
          id,
          key: change.key,
          path: change.path,
          source: change.source,
          browser: output.browser,
          serverFile,
        });
        await Bun.write(serverFile, output.server);
      }
      completed = true;
      return {
        async discard() {
          await Promise.all(compiled.map((version) => rm(version.serverFile, { force: true })));
        },
        publish() {
          const retired = previous;
          previous = current;
          current = new Map(current);
          for (const version of compiled) {
            current.set(version.key, version);
            options.sources.set(version.path, version.source);
          }
          const retained = new Set(
            [...current.values(), ...previous.values()].map((version) => version.id),
          );
          return Promise.all(
            [...retired.values()]
              .filter((version) => !retained.has(version.id))
              .map((version) => rm(version.serverFile, { force: true })),
          ).then(() => undefined);
        },
      };
    } finally {
      if (!completed)
        await Promise.all(compiled.map((version) => rm(version.serverFile, { force: true })));
    }
  }

  async function dispose() {
    await Promise.all(
      [
        ...new Set(
          [...current.values(), ...previous.values()].map((version) => version.serverFile),
        ),
      ].map((path) => rm(path, { force: true })),
    );
    current.clear();
    previous.clear();
  }
  return { versions, asset, stage, dispose };
}
