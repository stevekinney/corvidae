/**
 * The files a page needs to run `@lostgradient/cinder/enhance` on server HTML (COR-3482): the
 * module and its chunks, Cinder's stylesheet, a script that hydrates the same component for
 * comparison, and a small starter that exposes `window.enhance`.
 *
 * The bundling lives here, not in the spec: `ci:browser-fixtures` keys this directory and every
 * component's source, so a cached result can never hide a change to what these builds read.
 */
import { join, resolve } from 'node:path';

import { buildHydrationScript } from './hydrate-script.ts';

const core = resolve(import.meta.dirname, '../../../../core');

/**
 * Builds `scripts/index.js`, `scripts/hydrate.js`, `scripts/boot.js` and `styles/all.css` into
 * `directory`. `fixture` is the Svelte component that `window.hydrateFixture(props)` hydrates.
 */
export async function buildEnhancePage(directory: string, fixture: string): Promise<void> {
  const scripts = await Bun.build({
    entrypoints: [resolve(core, 'src/enhance/index.ts')],
    outdir: join(directory, 'scripts'),
    target: 'browser',
    splitting: true,
    naming: { entry: '[name].js', chunk: '[name]-[hash].js' },
  });
  const styles = await Bun.build({
    entrypoints: [resolve(core, 'src/styles/all.css')],
    outdir: join(directory, 'styles'),
    naming: { entry: 'all.css', asset: '[name]-[hash].[ext]' },
  });
  await buildHydrationScript(directory, fixture);
  for (const result of [scripts, styles]) {
    if (!result.success) throw new AggregateError(result.logs, 'A bundle did not build.');
  }
  await Bun.write(
    join(directory, 'scripts/boot.js'),
    "import { enhance } from './index.js';\nwindow.enhance = () => enhance(document.body);\n",
  );
}
