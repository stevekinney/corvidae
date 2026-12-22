import { dirname, join } from 'node:path';

import { componentMatrix } from './component-matrix-axes.ts';

import { componentExportNameFor, examplePath } from './component-sources.ts';
import { discoverComponentDefinitions, discoverExamples } from './discover.ts';
import { readExampleMetadata } from './example-metadata.ts';
import { PLAYGROUND_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';

export async function exampleLoaderPlugin(): Promise<Bun.BunPlugin> {
  const definitions = await discoverComponentDefinitions();
  const entries = await Promise.all(
    definitions.map(async ({ name: kebabName, source, importPath }) => {
      const scenarios = await discoverExamples(kebabName);
      // Only the titles travel with the picker. The examples themselves stay lazy.
      const chatStates =
        kebabName === 'chat'
          ? await Promise.all(
              scenarios.map(async (scenario) => {
                const { title } = await readExampleMetadata(
                  examplePath(source, kebabName, scenario),
                );
                return { scenario, title };
              }),
            )
          : undefined;
      // The grid the theme builder draws above a component's examples (UX audit B13).
      const schema = Bun.file(join(dirname(source.manifestPath), kebabName, 'schema.json'));
      const matrix = (await schema.exists())
        ? componentMatrix(kebabName, await schema.json())
        : null;
      return {
        kebabName,
        chatStates,
        matrix: JSON.stringify(matrix),
        component: `export { ${componentExportNameFor(source, kebabName)} } from ${JSON.stringify(importPath)};`,
        scenarios: scenarios.map(
          (scenario) =>
            `${JSON.stringify(scenario)}: () => import(${JSON.stringify(examplePath(source, kebabName, scenario))})`,
        ),
      };
    }),
  );
  const chatStates = entries.find(({ kebabName }) => kebabName === 'chat')?.chatStates ?? [];
  const byName = new Map(entries.map((entry) => [entry.kebabName, entry.component]));
  return {
    name: 'cinder-playground-examples',
    setup(build) {
      build.onLoad({ filter: /[/\\]example-loaders\.ts$/ }, () => ({
        loader: 'ts',
        contents: `export const chatStates = ${JSON.stringify(chatStates)};
        export const exampleLoaders = {
          ${entries
            .map(
              ({ kebabName, scenarios, matrix }) => `${JSON.stringify(kebabName)}: {
              component: () => import(${JSON.stringify(`./.example-component/${kebabName}.ts`)}),
              scenarios: { ${scenarios.join(',\n')} },
              matrix: ${matrix},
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

/**
 * The stylesheets of every component workspace under `components/<package>/src/`: core, chat,
 * editor and each family. Anchored at the repository's `components/` directory, so a
 * playground-owned stylesheet and a dependency's keep bundling. Naming the packages instead
 * left each extracted family's CSS in the initial payload of every route (COR-2087).
 */
const ROUTE_STYLES_FILTER = new RegExp(
  `^${escapeRegularExpression(join(REPOSITORY_ROOT, 'components'))}[/\\\\][^/\\\\]+[/\\\\]src[/\\\\].*\\.css$`,
);

function escapeRegularExpression(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** Package CSS is served by the route's Cinder sidecars, including lazy example dependencies. */
export const routeStylesPlugin: Bun.BunPlugin = {
  name: 'cinder-route-styles',
  setup(build) {
    build.onLoad({ filter: ROUTE_STYLES_FILTER }, () => ({
      loader: 'css',
      contents: '',
    }));
  },
};
