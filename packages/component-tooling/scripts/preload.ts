import { plugin } from 'bun';
import { afterEach } from 'bun:test';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { ensureCinderGenerated } from '../../../components/core/scripts/ensure-cinder-generated.ts';

import {
  configureAsyncUtilityDeadline,
  registerGlobalCleanup,
  setupHappyDom,
  sveltePlugin,
} from '@lostgradient/testing';

// The shared preload serves the package whose tests are running: `bun test` runs in its directory.
const sourceDirectory = resolve(process.cwd(), 'src').replaceAll('\\', '/');

/**
 * The `src` directories whose test fixtures and examples may carry a `<style>` block: the running
 * package's, and for a package beside the others in `components/` (the examples workspace mounts
 * every family's examples and fixtures) each sibling's too.
 */
const styleBlockSourceDirectories: readonly string[] = (() => {
  const directories = new Set([sourceDirectory]);
  const components = resolve(process.cwd(), '..').replaceAll('\\', '/');
  if (components.endsWith('/components')) {
    for (const entry of readdirSync(components, { withFileTypes: true })) {
      if (entry.isDirectory()) directories.add(`${components}/${entry.name}/src`);
    }
  }
  return [...directories];
})();

export function allowCinderTestStyleBlock(path: string): boolean {
  const normalizedPath = path.replaceAll('\\', '/');
  const root = styleBlockSourceDirectories.find((directory) =>
    normalizedPath.startsWith(`${directory}/`),
  );
  if (root === undefined) return false;

  const relativePath = normalizedPath.slice(root.length + 1);
  return (
    relativePath.startsWith('test/fixtures/') ||
    // A documentation example may carry its own `<style>` block; the shared every-example-mounts
    // test imports each one, so it must compile here as it does in the playground.
    /^(?:lib\/)?components\/[^/]+\/examples\/[^/]+\.example\.svelte$/.test(relativePath) ||
    /^components\/[^/]+\/[^/]+\.fixture\.svelte$/.test(relativePath)
  );
}

// Install happy-dom DOM globals BEFORE any test file's static imports resolve.
// Two reasons:
//
//   1. Several test files (notably review-editor / editor integrations)
//      transitively import `decode-named-character-reference/index.dom.js`,
//      which reads `document` at module-init under the `browser` export
//      condition. Without globals installed at preload time, those imports
//      fail before any test body runs.
//
//   2. Pre-installing happy-dom lets every test file use a STATIC import for
//      `@testing-library/svelte` instead of a top-level `await import(...)`.
//      Bun's test runner deadlocks when many test files race to dynamically
//      import the same module at module-init time (a real reproducible bug
//      — banner + number-input alone hangs together). Static imports avoid
//      the race.
setupHappyDom();

// Cinder's token artifacts are generated, not tracked, and a test imports them through its index.
// A direct `bun test` bypasses Turbo's `metadata` task, so make sure they exist before any test file
// loads (a no-op while they are present and fresh).
await ensureCinderGenerated();

await plugin(sveltePlugin({ generate: 'client', allowStyleBlock: allowCinderTestStyleBlock }));

// Register ONE global afterEach(cleanup) here, before any test file loads, so
// every component test's render() is unmounted without each file needing its
// own cleanup boilerplate. See register-global-cleanup.ts for the full why.
await registerGlobalCleanup(afterEach);

// Testing Library's asynchronous utilities wait up to the hang guard, not one second.
await configureAsyncUtilityDeadline();
