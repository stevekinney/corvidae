import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import * as newestSvelte from 'svelte-newest/compiler';
import * as workspaceSvelte from 'svelte/compiler';
import { isExampleDirectory, isTestArtifact } from './cinder-release-files.ts';
import { svelteCompileWarnings } from './svelte-compile-warnings.ts';

const root = resolve(import.meta.dir, '..');

/** The components each workspace would publish, under the release's own rules for what it leaves out. */
const published = Object.entries(
  Object.groupBy(
    [...new Bun.Glob('{components,packages}/*/src/**/*.svelte').scanSync({ cwd: root })]
      .filter((path) => !isTestArtifact(path) && !isExampleDirectory(path))
      .toSorted(),
    (path) => path.split('/').slice(0, 2).join('/'),
  ),
);

// Compiled once, outside any timed test: compiling a large workspace takes seconds. The workspace
// pins the oldest Svelte the peer ranges allow, which does not warn about what a newer one
// deprecates, so `svelte-newest` is an alias of a newer release for this test alone.
const results: { version: string; warnings: Map<string, string[]> }[] = [];
for (const compiler of [workspaceSvelte, newestSvelte]) {
  const warnings = new Map<string, string[]>();
  for (const [workspace, components = []] of published) {
    warnings.set(
      workspace,
      await svelteCompileWarnings({ compiler, directory: root, components, targets: [false] }),
    );
  }
  results.push({ version: compiler.VERSION, warnings });
}

describe.each(results)('Svelte $version', ({ warnings }) => {
  test.each(published.map(([workspace]) => workspace))(
    'compiles %s without warnings',
    (workspace) => {
      expect(warnings.get(workspace)).toEqual([]);
    },
  );
});
