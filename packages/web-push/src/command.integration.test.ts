/**
 * The published package, packed by the release packer and installed with npm: its
 * `generate-vapid-keys` command, and the installed sender given what the command printed.
 *
 * Every process runs at module scope; the tests assert on what they recorded. No assertion here
 * holds a private key as a value a failure would print.
 */

import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { afterAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { REFUSED_ENDPOINTS } from './endpoint.test-support.ts';

const repository = resolve(import.meta.dir, '../../..');
const root = await mkdtemp(join(tmpdir(), 'web-push-command-'));
const consumer = join(root, 'consumer');
/** The directories the command runs with as its working, home and temporary directories. */
const sandbox = join(root, 'sandbox');

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Runs a process to completion and returns what it printed; throws when it fails. */
async function run(
  command: string[],
  options: { cwd: string; env?: Record<string, string>; stdin?: Buffer },
) {
  const result = await runWithHangGuard(command, options);
  if (!result.success) throw new Error(`${command[0]} failed: ${result.stderr.toString()}`);
  return { output: result.stdout.toString(), errors: result.stderr.toString() };
}

/** Every file under a directory, with what would change if it were written. */
async function filesUnder(directory: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const path of await readdir(directory, { recursive: true })) {
    const information = await stat(join(directory, path));
    found.set(path, `${information.size} ${information.mtimeMs}`);
  }
  return found;
}

for (const directory of ['consumer', 'sandbox/work', 'sandbox/home', 'sandbox/temporary']) {
  await mkdir(join(root, directory), { recursive: true });
}
await Bun.write(join(consumer, 'package.json'), '{"private":true,"type":"module"}');
await run(
  [
    'bun',
    'scripts/pack-agent-library-release.ts',
    '--package',
    'web-push',
    '--version',
    '0.0.0',
    '--outdir',
    join(root, 'archive'),
  ],
  { cwd: repository },
);
await run(
  [
    'npm',
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--offline',
    join(root, 'archive/lostgradient-web-push-0.0.0.tgz'),
  ],
  { cwd: consumer },
);

// The scripts that use the installed package are written before the files are listed.
// The keys reach this one on standard input, so no file or argument holds them.
await Bun.write(
  join(consumer, 'send.mjs'),
  `
  import { createECDH, randomBytes, webcrypto } from 'node:crypto';
  import { sendWebPush } from '@lostgradient/web-push';

  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const keys = JSON.parse(input);
  const userAgent = createECDH('prime256v1');
  let authorization = '';
  const result = await sendWebPush(
    {
      endpoint: 'https://push.example.net/a',
      keys: {
        p256dh: userAgent.generateKeys('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
    },
    'installed',
    {
      vapid: { ...keys, subject: 'mailto:push@example.com' },
      fetch: async (url, init) => {
        authorization = init.headers.Authorization;
        return new Response(null, { status: 201 });
      },
    },
  );
  const [, token] = /^vapid t=([^,]+), k=/.exec(authorization);
  const [header, claims, signature] = token.split('.');
  const publicKey = await webcrypto.subtle.importKey(
    'raw',
    Buffer.from(keys.publicKey, 'base64url'),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const verified = await webcrypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    publicKey,
    Buffer.from(signature, 'base64url'),
    Buffer.from(header + '.' + claims),
  );
  process.stdout.write(JSON.stringify({ result, verified }));
`,
);
await Bun.write(
  join(consumer, 'internal.mjs'),
  `await import('@lostgradient/web-push/dist/encryption.js').then(
     () => process.stdout.write('imported'),
     (error) => process.stdout.write(error.code),
   );`,
);

// The command's `#!/usr/bin/env node` needs a path that holds Node, and nothing else of ours.
const node = Bun.which('node');
if (node === null) throw new Error('This test needs Node');
// Every refused endpoint, given to the installed sender: what it requested and what it let through.
await Bun.write(
  join(consumer, 'refuse.mjs'),
  `
  import { createECDH, randomBytes } from 'node:crypto';
  import { sendWebPush } from '@lostgradient/web-push';

  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const { keys, endpoints } = JSON.parse(input);
  const userAgent = createECDH('prime256v1');
  const subscriptionKeys = {
    p256dh: userAgent.generateKeys('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
  let requests = 0;
  const notRefused = [];
  for (const endpoint of endpoints) {
    const code = await sendWebPush({ endpoint, keys: subscriptionKeys }, 'x', {
      vapid: { ...keys, subject: 'mailto:push@example.com' },
      fetch: async () => {
        requests += 1;
        return new Response(null, { status: 201 });
      },
    }).then(() => 'sent', (error) => error.code);
    if (code !== 'endpoint-refused') notRefused.push(endpoint);
  }
  process.stdout.write(JSON.stringify({ requests, notRefused }));
`,
);

const filesBefore = await filesUnder(root);
const generated = await run([join(consumer, 'node_modules/.bin/generate-vapid-keys')], {
  cwd: join(sandbox, 'work'),
  env: {
    PATH: dirname(node),
    HOME: join(sandbox, 'home'),
    TMPDIR: join(sandbox, 'temporary'),
  },
});
const filesAfter = await filesUnder(root);

const sent: string[] = [];
for (const runtime of ['node', 'bun']) {
  const answer = await run([runtime, 'send.mjs'], {
    cwd: consumer,
    stdin: Buffer.from(generated.output),
  });
  sent.push(answer.output);
}
const internal = await run(['node', 'internal.mjs'], { cwd: consumer });
const refused = await run(['node', 'refuse.mjs'], {
  cwd: consumer,
  stdin: Buffer.from(
    JSON.stringify({
      keys: JSON.parse(generated.output) as unknown,
      endpoints: Object.values(REFUSED_ENDPOINTS).flat(),
    }),
  ),
});

test('the installed sender refuses every refused endpoint under Node', () => {
  expect(JSON.parse(refused.output)).toEqual({ requests: 0, notRefused: [] });
});

test('the command prints one key pair to standard output and writes no file', async () => {
  const { output, errors } = generated;
  expect(filesAfter).toEqual(filesBefore);
  expect(errors).toBe('');
  expect(output.endsWith('}\n') && output.indexOf('\n') === output.length - 1).toBe(true);
  const keys = JSON.parse(output) as { publicKey: string; privateKey: string };
  expect(Object.keys(keys)).toEqual(['publicKey', 'privateKey']);
  expect(/^[A-Za-z0-9_-]{87}$/.test(keys.publicKey)).toBe(true);
  expect(/^[A-Za-z0-9_-]{43}$/.test(keys.privateKey)).toBe(true);
  const publicKey = Buffer.from(keys.publicKey, 'base64url');
  expect([publicKey.length, publicKey[0]]).toEqual([65, 4]);
  expect(Buffer.from(keys.privateKey, 'base64url').length).toBe(32);
  for (const path of filesAfter.keys()) {
    const information = await stat(join(root, path));
    if (!information.isFile()) continue;
    const content = await Bun.file(join(root, path)).text();
    expect(content.includes(keys.privateKey)).toBe(false);
  }
});

test('the installed sender accepts exactly the printed strings, under Node and Bun', () => {
  expect(sent.map((output) => JSON.parse(output) as unknown)).toEqual([
    { result: { outcome: 'delivered' }, verified: true },
    { result: { outcome: 'delivered' }, verified: true },
  ]);
});

test('the installed package exposes only its root entry', () => {
  expect(internal.output).toBe('ERR_PACKAGE_PATH_NOT_EXPORTED');
});
