import { join } from 'node:path';

import { componentExportNameFor, examplePath } from './component-sources.ts';
import { discoverComponentDefinitions, discoverExamples } from './discover.ts';
import { PLAYGROUND_ROOT } from './playground-paths.ts';

export async function exampleLoaderPlugin(): Promise<Bun.BunPlugin> {
  const definitions = await discoverComponentDefinitions();
  const entries = await Promise.all(
    definitions.map(async ({ name: kebabName, source, importPath }) => {
      const scenarios = await discoverExamples(kebabName);
      return {
        kebabName,
        component: `export { ${componentExportNameFor(source, kebabName)} } from ${JSON.stringify(importPath)};`,
        scenarios: scenarios.map(
          (scenario) =>
            `${JSON.stringify(scenario)}: () => import(${JSON.stringify(examplePath(source, kebabName, scenario))})`,
        ),
      };
    }),
  );
  const byName = new Map(entries.map((entry) => [entry.kebabName, entry.component]));
  return {
    name: 'cinder-playground-examples',
    setup(build) {
      build.onLoad({ filter: /[/\\]example-loaders\.ts$/ }, () => ({
        loader: 'ts',
        contents: `export const exampleLoaders = {
          ${entries
            .map(
              ({ kebabName, scenarios }) => `${JSON.stringify(kebabName)}: {
              component: () => import(${JSON.stringify(`./.example-component/${kebabName}.ts`)}),
              scenarios: { ${scenarios.join(',\n')} },
            }`,
            )
            .join(',\n')}
        };`,
      }));
      build.onResolve({ filter: /^\.\/\.example-component\// }, ({ path }) => ({
        path: join(PLAYGROUND_ROOT, 'src', path),
        namespace: 'file',
      }));
      build.onLoad({ filter: /[/\\]\.example-component[/\\][^/\\]+\.ts$/ }, ({ path }) => {
        const name = path.slice(path.lastIndexOf('/') + 1, -3);
        const contents = byName.get(name);
        if (contents === undefined) throw new Error(`Unknown playground component ${name}`);
        return { contents, loader: 'ts' };
      });
    },
  };
}

/** Package CSS is served by the route's Cinder sidecars, including lazy example dependencies. */
export const routeStylesPlugin: Bun.BunPlugin = {
  name: 'cinder-route-styles',
  setup(build) {
    build.onLoad({ filter: /[/\\]components[/\\](?:cinder|chat|editor)[/\\].*\.css$/ }, () => ({
      loader: 'css',
      contents: '',
    }));
  },
};
