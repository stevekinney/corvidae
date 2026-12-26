import { buildProduction } from '@lostgradient/velveteen/build';
import { buildRouteManifest } from '@lostgradient/velveteen/routing';
import { generateRouteTypes } from '@lostgradient/velveteen/types';
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const project = import.meta.dir;
const routesDirectory = join(project, 'routes');
const artifact = join(project, 'artifact');

// The `./$types` that each route imports.
await generateRouteTypes(await buildRouteManifest(routesDirectory), {
  outputDirectory: join(project, '.velveteen/types'),
});

const generation = await buildProduction({
  projectDirectory: project,
  routesDirectory,
  outputDirectory: join(project, 'output'),
  runtime: 'workers',
});

await rm(artifact, { recursive: true, force: true });
const bundle = await Bun.build({
  entrypoints: [join(project, 'worker.ts')],
  outdir: join(artifact, 'worker'),
  target: 'node',
  format: 'esm',
  conditions: ['workerd', 'worker'],
  external: ['node:*', 'cloudflare:*'],
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'velveteen-generation',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/velveteen-(manifest|registry)\.js$/ }, ({ path }) => ({
          path: join(generation.directory, path),
        }));
      },
    },
  ],
});
if (!bundle.success) throw new AggregateError(bundle.logs, 'The Worker did not bundle');

// The files a browser may ask for, at the paths they are asked for.
for (const asset of generation.manifest.assets) {
  const destination = join(artifact, 'public', asset.url);
  await mkdir(dirname(destination), { recursive: true });
  await cp(join(generation.directory, asset.file), destination);
}
