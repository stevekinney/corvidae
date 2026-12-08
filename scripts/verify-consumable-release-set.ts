import { $ } from 'bun';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sveltePlugin } from '../testing/testing/src/svelte-plugin.ts';
import { findLocalReferences } from '../testing/workerd/src/consumer-installation.ts';
import { startBundledWorker } from '../testing/workerd/src/workerd.ts';

const [cinder, armorer] = process.argv.slice(2);
if (!cinder || !armorer) {
  throw new Error('Usage: bun scripts/verify-consumable-release-set.ts <cinder.tgz> <armorer.tgz>');
}
const tarballs = [resolve(cinder), resolve(armorer)];
const serverOnlyValue = 'synthetic-server-only-release-fixture-9c1ee303';

const workerFixture = `
import { Button } from '@lostgradient/cinder';
import { createTool, createToolCall, createToolbox } from 'armorer';
import { render } from 'svelte/server';

export default {
  async fetch() {
    const tool = createTool({
      name: 'fixture-echo',
      description: 'Return a deterministic value',
      execute: async () => 'Ready from installed packages',
    });
    const toolbox = createToolbox([tool]);
    const result = await toolbox.execute(createToolCall(tool.name, {}), { ownerId: 'consumer' });
    if (result.error) throw new Error('Installed tool did not execute');
    const page = render(Button, { props: { 'aria-label': String(result.content) } });
    return new Response(page.body, { headers: { 'content-type': 'text/html' } });
  },
};
`;

const hostFixture = `
import assert from 'node:assert/strict';
import { createTool, createToolCall, createToolbox } from 'armorer';

import { serverOnlyValue } from './server-configuration.ts';

assert.ok(serverOnlyValue.length > 0);

const tool = createTool({
  name: 'packed-echo',
  description: 'Returns a fixed test value.',
  execute: async () => 'packed tool',
});
const toolbox = createToolbox([tool]);
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch() {
    const result = await toolbox.execute(createToolCall(tool.name, {}), { ownerId: 'smoke' });
    return Response.json({ content: result.content, error: result.error });
  },
});
const address = server.url;
try {
  const response = await fetch(address);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { content: 'packed tool' });
} finally {
  await server.stop(true);
}
await assert.rejects(fetch(address));
console.log('Packed Bun tool host served a request and disposed its listener');
`;

const browserFixture = `
export { Dropdown, SideNavigation } from '@lostgradient/cinder';
export { materializeToolCall } from 'armorer/protocol';
import '@lostgradient/cinder/styles';
`;

async function install(directory: string): Promise<void> {
  await mkdir(directory);
  await Bun.write(join(directory, 'package.json'), '{"private":true,"type":"module"}');
  await $`npm install --no-save --package-lock=false --ignore-scripts --no-audit --no-fund ${tarballs}`.cwd(
    directory,
  );
  assert.deepEqual(
    await findLocalReferences(directory),
    [],
    'Consumer resolved local dependencies',
  );
}

async function verifyWorker(directory: string): Promise<void> {
  const entry = join(directory, 'worker.ts');
  await Bun.write(entry, workerFixture);
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'node',
    conditions: ['workerd', 'worker'],
    external: ['node:*', 'cloudflare:*'],
  });
  if (!result.success) throw new AggregateError(result.logs, 'Worker server build failed');
  const program = result.outputs.find((output) => output.path.endsWith('.js'));
  assert.ok(program, 'Worker server build did not emit a script');
  const worker = startBundledWorker({}, 'consumer.mjs', await program.text());
  try {
    const response = await worker.dispatchFetch('https://consumer.test/');
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<button\b[^>]*aria-label="Ready from installed packages"/);
  } finally {
    await worker.dispose();
  }
  await assert.rejects(worker.dispatchFetch('https://consumer.test/'));
}

async function verifyBrowser(entry: string): Promise<void> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    conditions: ['browser', 'svelte'],
    metafile: true,
    plugins: [sveltePlugin({ generate: 'client', development: false })],
  });
  if (!result.success) throw new AggregateError(result.logs, 'Local host browser build failed');
  const inputs = Object.keys(result.metafile?.inputs ?? {});
  const cinderInputs = inputs.filter((input) => input.includes('/@lostgradient/cinder/'));
  assert.ok(cinderInputs.length > 0, 'Browser build did not consume Cinder');
  assert.ok(cinderInputs.every((input) => input.includes('/@lostgradient/cinder/lib/')));
  assert.ok(result.outputs.some((output) => output.path.endsWith('.css')));
  const armorerInputs = inputs.filter((input) => input.includes('node_modules/armorer/'));
  assert.ok(armorerInputs.some((input) => input.endsWith('/dist/protocol/index.js')));
  assert.ok(armorerInputs.every((input) => /\/dist\/(protocol|internal\/lifecycle)\//.test(input)));
  assert.ok(
    !inputs.some((input) => /\/(server-configuration|host)\.ts$/.test(input)),
    'Browser build imported a server module',
  );
  for (const output of result.outputs) {
    const contents = await output.text();
    assert.ok(!contents.includes(serverOnlyValue), 'Browser build exposed a server value');
  }
}

const root = await mkdtemp(join(tmpdir(), 'corvidae-release-consumers-'));
try {
  const sem = join(root, 'sem');
  await install(sem);
  await verifyWorker(sem);

  const interborough = join(root, 'interborough');
  await install(interborough);
  const browser = join(interborough, 'browser.ts');
  const browserWithServerModule = join(interborough, 'browser-with-server-module.ts');
  const browserWithServerValue = join(interborough, 'browser-with-server-value.ts');
  const host = join(interborough, 'host.ts');
  await Bun.write(host, hostFixture);
  await Bun.write(browser, browserFixture);
  await Bun.write(
    join(interborough, 'server-configuration.ts'),
    `export const serverOnlyValue = ${JSON.stringify(serverOnlyValue)};\n`,
  );
  await Bun.write(
    browserWithServerModule,
    "export * from './browser.ts'; export { serverOnlyValue } from './server-configuration.ts';",
  );
  await Bun.write(
    browserWithServerValue,
    `export * from './browser.ts'; export const serverOnlyValue = ${JSON.stringify(serverOnlyValue)};`,
  );
  await $`bun --no-install ${host}`.cwd(interborough);
  await verifyBrowser(browser);
  await assert.rejects(
    verifyBrowser(browserWithServerModule),
    /Browser build imported a server module/,
  );
  await assert.rejects(
    verifyBrowser(browserWithServerValue),
    /Browser build exposed a server value/,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
