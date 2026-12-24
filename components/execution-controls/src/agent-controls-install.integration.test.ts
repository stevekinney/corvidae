/**
 * The shared agent controls (COR-3246) installed from a tarball into a Svelte consumer outside the
 * repository. The consumer installs, type-checks, server-renders and builds with npm and Node alone;
 * Chromium then hydrates what Node rendered. Nothing is published.
 *
 * By default this commit packs the controls, Cinder and model-connections. With
 * `CORVIDAE_AGENT_CONTROLS_PACKAGE` set to a version on npm (`0.1.0`) or to the absolute path of a
 * packed tarball, the consumer installs that instead, beside the oldest Cinder and model-connections
 * its manifest accepts, both from npm.
 *
 * The export map and ranges below are the published contract: an entry that goes missing fails here.
 */
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

import { environmentConfiguration } from '@lostgradient/testing/environment-configuration';
import { runWithHangGuard } from '@lostgradient/testing/hang-guard';

import repositoryManifest from '../../../package.json';
import { holdsSecret, integrityOf } from '../../../scripts/agent-library-candidate.ts';
import { oldestAcceptedInstalls } from '../../../scripts/release-ranges.ts';
import controlsManifest from '../package.json';
import { consumerSources } from './agent-controls-consumer.test-support.ts';

const repository = join(import.meta.dir, '../../..');
const packageName = controlsManifest.name;
const archivePrefix = packageName.replace('@', '').replace('/', '-');
const fixtureVersion = '0.0.0';
/** A version on npm or a tarball's path, when this commit's own pack is not what is under test. */
const released = environmentConfiguration().agentControlsPackage || undefined;
const releasedTarball = released?.endsWith('.tgz') ? released : undefined;
// Cinder's own dependency on Markdown, taken from the registry.
const markdownVersion = '0.8.0';
const registry = 'https://registry.npmjs.org/';
const range = '>=0.0.0 <1.0.0';

async function run(command: string[], cwd: string): Promise<string> {
  const result = await runWithHangGuard(command, {
    cwd,
    // Packing and installing announce each step: the guard bounds the silence between steps, not
    // their sum, which a loaded runner can stretch past it.
    outputIsProgress: true,
  });
  if (!result.success) {
    throw new Error(
      `${command.join(' ')} failed (${result.exitCode}):\n${result.stderr.toString()}\n${result.stdout.toString()}`,
    );
  }
  return result.stdout.toString();
}

async function filesOf(directory: string): Promise<string[]> {
  const files = await Array.fromAsync(
    new Bun.Glob('**/*').scan({ cwd: directory, dot: true, onlyFiles: true }),
  );
  return files.toSorted();
}

const scratch = await mkdtemp(join(tmpdir(), 'corvidae-agent-controls-'));
afterAll(() => rm(scratch, { recursive: true, force: true }));
const tarballs = join(scratch, 'tarballs');

async function packControls(outdir: string): Promise<string> {
  await run(
    [
      'bun',
      'scripts/pack-cinder-release.ts',
      '--package',
      packageName.replace('@lostgradient/', ''),
      '--version',
      fixtureVersion,
      '--cinder-version',
      fixtureVersion,
      '--model-connections-version',
      fixtureVersion,
      '--outdir',
      outdir,
    ],
    repository,
  );
  return join(outdir, `${archivePrefix}-${fixtureVersion}.tgz`);
}

/** The Cinder and model-connections this commit packs, for its own pack of the controls. */
async function packDependencies(): Promise<string[]> {
  await run(
    [
      'bun',
      'scripts/pack-cinder-release.ts',
      '--package',
      'cinder',
      '--version',
      fixtureVersion,
      '--markdown-version',
      markdownVersion,
      '--outdir',
      tarballs,
    ],
    repository,
  );
  await run(
    [
      'bun',
      'scripts/pack-agent-library-release.ts',
      '--package',
      'model-connections',
      '--version',
      fixtureVersion,
      '--outdir',
      tarballs,
    ],
    repository,
  );
  return ['cinder', 'model-connections'].map((name) =>
    join(tarballs, `lostgradient-${name}-${fixtureVersion}.tgz`),
  );
}

/** Downloads the published tarball, so the checks below read the bytes npm serves. */
async function downloadPublished(version: string): Promise<string> {
  await mkdir(tarballs, { recursive: true });
  await run(
    [
      'npm',
      'pack',
      `${packageName}@${version}`,
      `--registry=${registry}`,
      '--pack-destination',
      tarballs,
    ],
    scratch,
  );
  return join(tarballs, `${archivePrefix}-${version}.tgz`);
}

const dependencyArchives = released === undefined ? await packDependencies() : [];
const controls =
  released === undefined
    ? await packControls(tarballs)
    : (releasedTarball ?? (await downloadPublished(released)));
const repacked = released === undefined ? await packControls(join(scratch, 'again')) : undefined;
// The release workflow holds every tarball to these two before it installs it.
await run(['bunx', 'publint', 'run', '--strict', controls], repository);
await run(['bunx', 'attw', controls, '--profile', 'esm-only'], repository);

const extracted = join(scratch, 'extracted');
await mkdir(extracted);
await run(['tar', '-xzf', controls, '-C', extracted], scratch);
const packageRoot = join(extracted, 'package');
const packed = await filesOf(packageRoot);
const integrity = await integrityOf(controls);
process.stdout.write(
  `${packageName} ${released ?? 'this commit'} ${integrity}\n${packed.map((file) => `  ${file}`).join('\n')}\n`,
);
const packedManifest = await Bun.file(join(packageRoot, 'package.json')).json();
/** A version is installed by its exact registry coordinate, as an application would name it. */
const subject =
  released === undefined || releasedTarball !== undefined ? controls : `${packageName}@${released}`;

const consumer = join(scratch, 'consumer');
const sources = consumerSources(packageName);
for (const [name, text] of Object.entries(sources)) await Bun.write(join(consumer, name), text);
await Bun.write(join(consumer, 'package.json'), '{"private":true,"type":"module"}');
await Bun.write(join(consumer, '.npmrc'), `registry=${registry}\n`);
const catalog = repositoryManifest.catalog;
await run(
  [
    'npm',
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--save-exact',
    subject,
    // This commit's archives, or else the oldest releases the manifest under test accepts.
    ...(released === undefined ? dependencyArchives : oldestAcceptedInstalls(packedManifest, [])),
    // The oldest Svelte the packed peer range accepts.
    `svelte@${catalog.svelte}`,
    `svelte-check@${catalog['svelte-check']}`,
    `typescript@${catalog.typescript}`,
    // Pinned as `verify-cinder-release.ts` pins them.
    'vite@8.3.1',
    '@sveltejs/vite-plugin-svelte@7.3.0',
  ],
  consumer,
);
const typeCheck = await runWithHangGuard(
  ['node', 'node_modules/svelte-check/bin/svelte-check', '--fail-on-warnings'],
  { cwd: consumer, outputIsProgress: true },
);
await run(['node', 'server.mjs'], consumer);
await run(['node', 'build.mjs'], consumer);
const rendered = await Bun.file(join(consumer, 'server.html')).text();
const built = join(consumer, 'build');
const assets = await filesOf(built);

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname.slice(1);
    if (assets.includes(path)) return new Response(Bun.file(join(built, path)));
    if (path !== '') return new Response(undefined, { status: path === 'favicon.ico' ? 204 : 404 });
    const styles = assets
      .filter((asset) => asset.endsWith('.css'))
      .map((asset) => `<link rel="stylesheet" href="/${asset}">`)
      .join('');
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">${styles}</head><body><div id="app">${rendered}</div><script type="module" src="/client.js"></script></body></html>`,
      { headers: { 'content-type': 'text/html' } },
    );
  },
});
let browser: Browser | undefined;
afterAll(async () => {
  await browser?.close();
  await server.stop(true);
});

async function openPage(width: number): Promise<{ page: Page; diagnostics: string[] }> {
  browser ??= await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const diagnostics: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning')
      diagnostics.push(message.text());
  });
  page.on('pageerror', (error) => diagnostics.push(error.message));
  await page.goto(server.url.href);
  await page.waitForFunction(() => 'hydration' in window);
  return { page, diagnostics };
}

test('the packed export map and runtime ranges are the published contract', async () => {
  const manifest = await Bun.file(join(packageRoot, 'package.json')).json();
  const entry = (module: string) => ({
    types: `./.types/src/${module}.d.ts`,
    browser: `./lib/${module}.js`,
    svelte: `./lib/${module}.js`,
    default: `./dist/${module}.js`,
  });
  expect(manifest.name).toBe(packageName);
  expect(manifest.exports).toEqual({
    '.': entry('index'),
    './package.json': './package.json',
    './usage': entry('components/usage-breakdown/index'),
    './workers': entry('components/worker-list/index'),
  });
  // A release names the versions it was built against; this commit's pack names the fixtures'.
  const accepted =
    released === undefined ? range : expect.stringMatching(/^>=\d+\.\d+\.\d+ <1\.0\.0$/);
  expect(manifest.dependencies).toEqual({ '@lostgradient/model-connections': accepted });
  expect(manifest.peerDependencies).toEqual({
    '@lostgradient/cinder': accepted,
    '@lostgradient/model-connections': accepted,
    svelte: `^${catalog.svelte}`,
  });
});

if (repacked !== undefined) {
  test('packing the same source twice gives the same bytes', async () => {
    expect(await integrityOf(repacked)).toBe(integrity);
  });
}

/** The module specifiers of a shipped file; a component's are the ones its scripts name. */
function specifiersOf(file: string, text: string): string[] {
  if (file.endsWith('.css') || file.endsWith('.json') || file.endsWith('.md')) return [];
  const code = file.endsWith('.svelte')
    ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]).join('\n')
    : text;
  return ts.preProcessFile(code, true, true).importedFiles.map(({ fileName }) => fileName);
}

test('the tarball ships the library alone, with every import resolved and no credential', async () => {
  const manifest = await Bun.file(join(packageRoot, 'package.json')).json();
  const declared = new Set(Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }));
  // Sources, declarations and both builds: no fixture, browser suite or application directory.
  expect(
    packed.filter(
      (file) => !/^(package\.json|README\.md|LICENSE|(src|lib|dist|\.types)\/.+)$/.test(file),
    ),
  ).toEqual([]);
  expect(packed.filter((file) => /\.(test|test-support|playwright)\.|fixture/.test(file))).toEqual(
    [],
  );
  const unresolved: string[] = [];
  const secrets: string[] = [];
  for (const file of packed) {
    const text = await Bun.file(join(packageRoot, file)).text();
    if (holdsSecret(text)) secrets.push(file);
    for (const specifier of specifiersOf(file, text)) {
      if (specifier.startsWith('.')) {
        const target = resolve(packageRoot, dirname(file), specifier);
        const candidates = [target, target.replace(/\.js$/, '.d.ts'), `${target}.d.ts`];
        const found = await Promise.all(candidates.map((path) => Bun.file(path).exists()));
        if (!target.startsWith(packageRoot) || !found.includes(true)) {
          unresolved.push(`${file}: ${specifier}`);
        }
      } else {
        const name = specifier
          .split('/')
          .slice(0, specifier.startsWith('@') ? 2 : 1)
          .join('/');
        if (!declared.has(name)) unresolved.push(`${file}: ${specifier}`);
      }
    }
  }
  expect(unresolved).toEqual([]);
  // The server build imports Cinder and Svelte, and holds no copy of either.
  for (const module of [
    'index',
    'components/usage-breakdown/index',
    'components/worker-list/index',
  ]) {
    const server = await Bun.file(join(packageRoot, 'dist', `${module}.js`)).text();
    expect(specifiersOf(`${module}.js`, server), module).toEqual(
      expect.arrayContaining(['@lostgradient/cinder', 'svelte/internal/server']),
    );
  }
  expect(secrets).toEqual([]);
  for (const [name, text] of Object.entries(sources)) expect(holdsSecret(text), name).toBe(false);
  // The manifest names nothing the archive lacks.
  const named: string[] = manifest.files;
  expect(named.filter((entry) => !packed.some((file) => file.startsWith(`${entry}/`)))).toEqual([]);
  // The workspace's own commands mean nothing to a consumer.
  expect(await Bun.file(join(packageRoot, 'README.md')).text()).not.toContain('## Commands');
});

test('the installed tree has one Svelte and one Cinder, from the registry and these archives', async () => {
  const lockfile = (await Bun.file(join(consumer, 'package-lock.json')).json()) as {
    packages: Record<
      string,
      {
        version?: string;
        resolved?: string;
        integrity?: string;
        link?: boolean;
        optional?: boolean;
      }
    >;
  };
  // The bytes installed are the bytes the checks above read.
  const own = lockfile.packages[`node_modules/${packageName}`];
  expect(own?.integrity).toBe(integrity);
  if (released !== undefined && releasedTarball === undefined) expect(own?.version).toBe(released);
  const installed = Object.entries(lockfile.packages).filter(([path]) => path !== '');
  expect(installed.filter(([, entry]) => entry.link === true)).toEqual([]);
  expect(
    installed.filter(
      ([, entry]) =>
        entry.resolved !== undefined &&
        !entry.resolved.startsWith(registry) &&
        !entry.resolved.startsWith('file:'),
    ),
  ).toEqual([]);
  const archives = installed.filter(([, entry]) => entry.resolved?.startsWith('file:'));
  expect(archives.map(([path]) => path).toSorted()).toEqual(
    (released === undefined
      ? ['@lostgradient/cinder', '@lostgradient/model-connections', packageName]
      : releasedTarball === undefined
        ? []
        : [packageName]
    )
      .map((name) => `node_modules/${name}`)
      .toSorted(),
  );
  // No Bun runtime and no host router came along.
  expect(
    installed
      .map(([path]) => path)
      .filter((path) => /node_modules\/(bun|bun-types|@types\/bun|@sveltejs\/kit)$/.test(path)),
  ).toEqual([]);
  for (const name of ['svelte', '@lostgradient/cinder']) {
    const copies = await Array.fromAsync(
      new Bun.Glob(`**/node_modules/${name}/package.json`).scan({ cwd: consumer, dot: true }),
    );
    expect(copies).toEqual([`node_modules/${name}/package.json`]);
  }
  for (const [path, entry] of installed) {
    // The lockfile also lists other platforms' optional binaries, which are not on disk.
    if (entry.optional === true && !(await Bun.file(join(consumer, path, 'package.json')).exists()))
      continue;
    const stats = await lstat(join(consumer, path));
    expect(stats.isSymbolicLink(), path).toBe(false);
  }
  process.stdout.write(
    `lockfile: ${installed.length} packages, ${archives.length} from candidate archives, the rest from ${registry}\n`,
  );
});

test('the consumer type-checks against the installed declarations', () => {
  const output = `${typeCheck.stdout.toString()}\n${typeCheck.stderr.toString()}`;
  process.stdout.write(output);
  expect(typeCheck.exitCode, output).toBe(0);
});

test('Node renders every control from the installed package', () => {
  expect(rendered).toContain('aria-label="Model connections"');
  expect(rendered).toContain('aria-label="Hosted model connections"');
  expect(rendered).toContain('data-worker="worker-studio"');
  expect(rendered).toContain('aria-label="Reply usage"');
  expect(rendered).toContain('data-usage-status="failed"');
});

test('the browser hydrates the server markup, and keyboard selection emits one callback', async () => {
  const { page, diagnostics } = await openPage(1280);
  try {
    const hydration = await page.evaluate(
      () => (window as unknown as { hydration: { rendered: number; replaced: number } }).hydration,
    );
    process.stdout.write(`hydration: ${JSON.stringify(hydration)}\n`);
    expect(hydration.rendered).toBeGreaterThan(50);
    expect(hydration.replaced).toBe(0);
    const events = page.getByTestId('events');
    expect(await events.textContent()).toBe('');
    const interactive = page.locator('[data-host="interactive"]');
    await interactive.getByRole('radio', { name: 'Model one' }).focus();
    await page.keyboard.press('ArrowDown');
    await events.filter({ hasText: 'model' }).waitFor();
    expect(await events.textContent()).toBe('model first/two');
    expect(await interactive.getByRole('radio', { name: 'Model two' }).isChecked()).toBe(true);
    await interactive.getByRole('button', { name: /^Use for new work, aBuildServer/ }).focus();
    await page.keyboard.press('Enter');
    await events.filter({ hasText: 'worker' }).waitFor();
    expect(await events.textContent()).toBe('model first/two; worker worker-build-server');
    expect(diagnostics).toEqual([]);
  } finally {
    await page.close();
  }
});

test('a read-only hosted control cannot be changed', async () => {
  const { page, diagnostics } = await openPage(1280);
  try {
    const hosted = page.locator('[data-host="read-only"]');
    expect(await hosted.getByRole('button').count()).toBe(0);
    const radios = hosted.getByRole('radio');
    expect(await radios.count()).toBe(3);
    for (const radio of await radios.all()) expect(await radio.isDisabled()).toBe(true);
    const other = hosted.getByRole('radio', { name: 'Model two' });
    await other.click({ force: true });
    await other.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    expect(await other.isChecked()).toBe(false);
    expect(await hosted.getByRole('radio', { name: 'Model one' }).isChecked()).toBe(true);
    expect(await page.getByTestId('events').textContent()).toBe('');
    expect(diagnostics).toEqual([]);
  } finally {
    await page.close();
  }
});

test.each([320, 1280])('at %i px every control is styled and nothing overflows', async (width) => {
  const { page, diagnostics } = await openPage(width);
  try {
    const display = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => getComputedStyle(element).display);
    // Each of these is a block without its component's own stylesheet.
    expect(await display('.model-connection-picker')).toBe('grid');
    expect(await display('.worker-list__line')).toBe('flex');
    expect(await display('.usage-breakdown')).toBe('flex');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
    expect(diagnostics).toEqual([]);
  } finally {
    await page.close();
  }
});
