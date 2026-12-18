import { loadFixture } from '@lostgradient/testing/browser/fixture-loader';
import { assertUniqueFixtureNames, readManifest } from '@lostgradient/testing/browser/manifest';
import { manifestOutputPaths } from '@lostgradient/testing/browser/prepare-manifest';
import { createFixtureServer, handleFixtureRequest } from '@lostgradient/testing/browser/server';
import { rejectionOf, throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, relative, resolve } from 'node:path';
import type { Component } from 'svelte';
import { appFixtureDeclarations } from '../src/app-fixture-declarations.ts';
import { defaultManifestLayout } from './prepare-manifest.ts';
import { controlledBuild, developmentHost } from './server.test-support.ts';

const manifestPath = manifestOutputPaths(defaultManifestLayout).manifest;
const noDeclarations = { appFixtureDeclarations: {} };

test('native fixture routes preserve hash, snapshot, asset, and readiness contracts', async () => {
  const outputDirectory = await mkdtemp(resolve(tmpdir(), 'corvidae-native-fixtures-'));
  await Bun.write(
    resolve(outputDirectory, 'index.html'),
    '<html lang="en"><body>fixture</body></html>',
  );
  await Bun.write(resolve(outputDirectory, 'fixture.css'), '.fixture { color: red; }');
  const server = createFixtureServer({
    outputDirectory,
    manifestPath: manifestPath,
    port: 0,
    development: false,
  });
  try {
    const manifest = readManifest(manifestPath);
    const entry = manifest.entries.find((candidate) => candidate.fixtures?.length);
    if (!entry?.fixtures?.[0]) throw new Error('Expected an actual fixture entry');
    const fixture = entry.fixtures[0];
    const named = `/page/${entry.slug}?fixture=${fixture.name}`;
    const request = (path: string) => fetch(new URL(path, server.url));
    const ready = await request('/ready');
    expect(ready.status).toBe(200);
    const manifestResponse = await request('/api/manifest');
    expect(await manifestResponse.json()).toEqual(manifest);
    const unknown = await request('/page/unknown-fixture');
    expect(unknown.status).toBe(404);
    const missingHash = await request(named);
    expect(missingHash.status).toBe(400);
    const staleHash = await request(`${named}&fixtureContentHash=${'0'.repeat(64)}`);
    expect(staleHash.status).toBe(409);
    const page = await request(
      `${named}&fixtureContentHash=${fixture.fixtureContentHash}&snapshot=1`,
    );
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('data-snapshot-mode');
    const stylesheet = await request('/fixture.css');
    expect(stylesheet.headers.get('content-type')).toContain('text/css');
    expect(await stylesheet.text()).toContain('.fixture');
    for (const path of ['/%E0%A4%A', '/..%2f..%2fpackage.json', '/%00']) {
      const malformed = await request(path);
      expect(malformed.status, path).toBe(400);
    }
    const missingAsset = await request('/missing.js');
    expect(missingAsset.status).toBe(404);
  } finally {
    await server.stop(true);
    await rm(outputDirectory, { recursive: true, force: true });
  }
});

test('a request that arrives during a rebuild is answered once the build resolves', async () => {
  const build = controlledBuild();
  let waiting = 0;
  const host = await developmentHost(() => {
    waiting += 1;
    return build.promise;
  });
  try {
    const response = host.request();
    await waitUntil(() => waiting === 1, { message: 'the request reached the rebuild wait' });
    build.release();
    const answered = await response;
    expect(answered.status).toBe(200);
    expect(await answered.text()).toContain('.fixture');
  } finally {
    await host.close();
  }
});

test('a failed rebuild answers requests with an error until the next build succeeds', async () => {
  const stderr = spyOn(process.stderr, 'write').mockImplementation(() => true);
  const failed = controlledBuild();
  let build = failed.promise;
  let waiting = 0;
  const host = await developmentHost(() => {
    waiting += 1;
    return build;
  });
  try {
    const pending = host.request();
    await waitUntil(() => waiting === 1, { message: 'the request reached the rebuild wait' });
    failed.fail(new Error('the rebuild failed'));
    const answered = await pending;
    expect(answered.status).toBe(500);
    expect(await answered.text()).toBe('the rebuild failed');

    // `serve.ts` queues the next build behind the failed one, and requests wait for that one.
    const recovered = controlledBuild();
    build = recovered.promise;
    const next = host.request();
    recovered.release();
    const recoveredResponse = await next;
    expect(recoveredResponse.status).toBe(200);
  } finally {
    stderr.mockRestore();
    await host.close();
  }
});

test('the generated fixture map contains exactly the owning component directories', async () => {
  const { fixtureModules } = await import('../.playwright/fixture-modules.ts');
  const sourceRoot = resolve(import.meta.dirname, '../src');
  // Cinder's component roots (core's, each family workspace's and the examples workspace's) and
  // Chat's.
  const expected = defaultManifestLayout.fixtureRoots.flatMap((root) =>
    Array.from(new Bun.Glob('*/*-fixtures.ts').scanSync({ cwd: root })).map((path) =>
      relative(sourceRoot, resolve(root, path)),
    ),
  );
  const paths = Object.keys(fixtureModules);
  expect(paths.toSorted()).toEqual(expected.toSorted());
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths) expect(basename(path)).toBe(`${basename(dirname(path))}-fixtures.ts`);
});

test('the generated manifest has one identity per component fixture name', () => {
  const manifest = readManifest(manifestPath);
  expect(() => assertUniqueFixtureNames(manifest.entries)).not.toThrow();
});

test('duplicate fixture identities fail with their component identity', () => {
  const fixture = {
    name: 'primary',
    mode: 'host' as const,
    fixtureContentHash: 'a'.repeat(64),
    category: 'visual-contract' as const,
  };
  expect(() =>
    assertUniqueFixtureNames([
      { name: 'Button', slug: 'button', route: '/page/button', fixtures: [fixture, fixture] },
    ]),
  ).toThrow("Duplicate fixture 'button/primary'.");
});

test('the same fixture name is allowed across distinct components', () => {
  const fixture = {
    name: 'assertion',
    mode: 'host' as const,
    fixtureContentHash: 'a'.repeat(64),
    category: 'visual-contract' as const,
  };
  expect(() =>
    assertUniqueFixtureNames([
      { name: 'Button', slug: 'button', route: '/page/button', fixtures: [fixture] },
      { name: 'Input', slug: 'input', route: '/page/input', fixtures: [fixture] },
    ]),
  ).not.toThrow();
});

test('every declared app fixture resolves and unknown names are rejected', async () => {
  const host: Component = () => ({});
  const appHostModules = Object.fromEntries(
    Object.keys(appFixtureDeclarations).map((component) => [
      `./fixtures/${component}.svelte`,
      async () => ({ default: host }),
    ]),
  );

  for (const [component, names] of Object.entries(appFixtureDeclarations)) {
    for (const name of names) {
      const loaded = await loadFixture(component, name, {
        fixtureModules: {},
        hostModules: {},
        appHostModules,
        appFixtureDeclarations,
      });
      expect(loaded.fixture).toMatchObject({
        name,
        host: `./app/${component}.svelte`,
      });
      expect(loaded.component).toBe(host);
    }
  }

  expect(
    await throwingRejectionOf(
      loadFixture('dropdown', 'unknown', {
        fixtureModules: {},
        hostModules: {},
        appHostModules,
        appFixtureDeclarations,
      }),
    ),
  ).toThrow("Fixture 'dropdown/unknown' was not found.");
});

const loadMissingHostDeclaration = async () => ({
  default: [{ name: 'assertion', host: './missing.svelte', category: 'visual-contract' as const }],
});

test('lazy fixture loading reports a missing selected host', async () => {
  const error = await loadFixture('example', 'assertion', {
    fixtureModules: {
      '../../../components/core/src/components/example/example-fixtures.ts':
        loadMissingHostDeclaration,
    },
    hostModules: {},
    appHostModules: {},
    ...noDeclarations,
  }).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  expect(error instanceof Error ? error.message : String(error)).toBe(
    "Fixture host './missing.svelte' was not found.",
  );
});

test('returns 400 for malformed component URI escapes', async () => {
  const response = await handleFixtureRequest(
    new Request('http://localhost/page/%E0%A4%A'),
    manifestPath,
    async () => '<html lang="en"></html>',
  );
  expect(response?.status).toBe(400);
  expect(await response?.text()).toContain('Invalid component URI');
});

test('unexpected manifest read errors reject readiness and manifest requests', async () => {
  for (const pathname of ['/ready', '/api/manifest']) {
    expect(
      await rejectionOf(
        handleFixtureRequest(
          new Request(`http://localhost${pathname}`),
          '/manifest-that-does-not-exist.json',
          async () => '<html lang="en"></html>',
        ),
      ),
    ).toBeInstanceOf(Error);
  }
});

test('source fixtures resolve hosts beside their owning package', async () => {
  const host: Component = () => ({});
  const fixture = {
    name: 'private-harness',
    host: './chat-private-harness.fixture.svelte',
    category: 'interaction-state' as const,
  };
  const loaded = await loadFixture('chat', fixture.name, {
    fixtureModules: {
      '../../../components/chat/src/lib/components/chat/chat-fixtures.ts': async () => ({
        default: [fixture],
      }),
    },
    hostModules: {
      '../../../components/chat/src/lib/components/chat/chat-private-harness.fixture.svelte':
        async () => ({ default: host }),
    },
    appHostModules: {},
    ...noDeclarations,
  });
  expect(loaded.fixture).toEqual(fixture);
  expect(loaded.component).toBe(host);
});

test('ambiguous source component owners fail rather than selecting a package', async () => {
  expect(
    await throwingRejectionOf(
      loadFixture('example', 'assertion', {
        fixtureModules: {
          '../../../components/core/src/components/example/example-fixtures.ts':
            loadMissingHostDeclaration,
          '../../../components/chat/src/lib/components/example/example-fixtures.ts':
            loadMissingHostDeclaration,
        },
        hostModules: {},
        appHostModules: {},
        ...noDeclarations,
      }),
    ),
  ).toThrow("Multiple fixture owners for 'example'.");
});
