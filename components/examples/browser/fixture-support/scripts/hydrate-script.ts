/**
 * The browser script that hydrates server HTML. The bundling lives here, not in a spec:
 * `ci:browser-fixtures` keys this directory and every component's source, so a cached result can
 * never hide a change to what the build reads.
 */
import { sveltePlugin } from '@lostgradient/testing';
import { join, resolve } from 'node:path';

const core = resolve(import.meta.dirname, '../../../../core');

/**
 * Builds `scripts/hydrate.js` into `directory`. It defines `window.hydrateFixture(props)`, which
 * hydrates the Svelte component at `fixture` into `#app`, and `window.mountFixture(props)`, which
 * adds one to the end of the page as a running application does.
 */
export async function buildHydrationScript(directory: string, fixture: string): Promise<void> {
  const hydration = join(directory, 'hydrate.ts');
  const runtime = Bun.resolveSync('svelte', core).replace('index-server', 'index-client');
  await Bun.write(
    hydration,
    `import { hydrate, mount } from ${JSON.stringify(runtime)};
import Fixture from ${JSON.stringify(fixture)};
window.mountFixture = (props) => { mount(Fixture, { target: document.body, props }); };
window.hydrateFixture = (props) => { hydrate(Fixture, { target: document.querySelector('#app'), props }); };
`,
  );
  const client = await Bun.build({
    entrypoints: [hydration],
    outdir: join(directory, 'scripts'),
    target: 'browser',
    conditions: ['svelte', 'browser'],
    plugins: [sveltePlugin({ generate: 'client', development: false })],
    // Component stylesheets come out beside the script, under the same name.
    naming: { entry: '[name].[ext]', asset: '[name]-[hash].[ext]' },
  });
  if (!client.success) throw new AggregateError(client.logs, 'A bundle did not build.');
}
