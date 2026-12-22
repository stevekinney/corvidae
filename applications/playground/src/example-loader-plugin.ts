import { readExampleMetadata } from '@lostgradient/component-tooling/scripts/lib/example-metadata.ts';
import { dirname, join } from 'node:path';

import { componentMatrix } from './component-matrix-axes.ts';

import { componentExportNameFor, examplePath } from './component-sources.ts';
import {
  discoverComponentDefinitions,
  discoverExamplesForDefinition,
  type DiscoveredComponent,
} from './discover.ts';
import { PLAYGROUND_ROOT, REPOSITORY_ROOT } from './playground-paths.ts';
import { humanizeComponentName } from './shell-app/humanize.ts';

export async function exampleLoaderPlugin(
  options: {
    definitions?: readonly DiscoveredComponent[];
    schemas?: ReadonlyMap<string, unknown>;
    exportNames?: ReadonlyMap<string, string>;
  } = {},
): Promise<Bun.BunPlugin> {
  const definitions = options.definitions ?? (await discoverComponentDefinitions());
  const entries = await Promise.all(
    definitions.map(async (definition) => {
      const { name: kebabName, source, importPath } = definition;
      const scenarios = await discoverExamplesForDefinition(definition);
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
      const liveSchema = options.schemas?.get(kebabName);
      const matrix =
        liveSchema !== undefined
          ? componentMatrix(kebabName, liveSchema)
          : (await schema.exists())
            ? componentMatrix(kebabName, await schema.json())
            : null;
      return {
        kebabName,
        label: humanizeComponentName(kebabName),
        chatStates,
        matrix: JSON.stringify(matrix),
        component: `export { ${options.exportNames?.get(kebabName) ?? componentExportNameFor(source, kebabName)} } from ${JSON.stringify(importPath)};`,
        scenarios: scenarios.map(
          (scenario) =>
            `${JSON.stringify(scenario)}: () => import(${JSON.stringify(examplePath(source, kebabName, scenario))})`,
        ),
      };
    }),
  );
  // The Show picker uses the same order in every frame and on every device.
  // Sort its labels while building the loader, before the workbench hydrates.
  entries.sort((first, second) => first.label.localeCompare(second.label, 'en'));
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
              ({ kebabName, label, scenarios, matrix }) => `${JSON.stringify(kebabName)}: {
              label: ${JSON.stringify(label)},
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
    build.onResolve(
      { filter: /^\/playground-styles\/theme-(?:builder|preview)\.css$/ },
      ({ path }) => ({
        path,
        external: true,
      }),
    );
    build.onLoad({ filter: ROUTE_STYLES_FILTER }, () => ({
      loader: 'css',
      contents: '',
    }));
  },
};
