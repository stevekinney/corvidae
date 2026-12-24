import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import * as newestSvelte from 'svelte-newest/compiler';
import * as workspaceSvelte from 'svelte/compiler';
import { isExampleDirectory, isTestArtifact } from './cinder-release-files.ts';
import { svelteCompileWarnings } from './svelte-compile-warnings.ts';

const root = resolve(import.meta.dir, '..');

/** The components each workspace would publish, under the release's own rules for what it leaves out. */
const published = Object.groupBy(
  [...new Bun.Glob('{components,packages}/*/src/**/*.svelte').scanSync({ cwd: root })]
    .filter((path) => !isTestArtifact(path) && !isExampleDirectory(path))
    .toSorted(),
  (path) => path.split('/').slice(0, 2).join('/'),
);

// The workspace pins the oldest Svelte the peer ranges allow, which does not warn about what a newer
// one deprecates. `svelte-newest` is an alias of a newer release for this test alone.
describe.each([workspaceSvelte, newestSvelte])('Svelte $VERSION', (compiler) => {
  test.each(Object.entries(published))(
    'compiles %s without warnings',
    async (_, components = []) => {
      const warnings = await svelteCompileWarnings({
        compiler,
        directory: root,
        components,
        targets: [false],
      });
      expect(warnings).toEqual([]);
    },
  );
});
