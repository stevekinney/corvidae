/**
 * The command in its own process, where a catalog module shares the process with the key and can
 * fail in ways nothing around the command catches. None of these catalogs reaches Stripe.
 */

import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { afterAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Assembled, so that no file holds a string a secret scanner reads as a live key. */
const KEY = ['sk', 'test', '51ChildProcessKeyThatMustNeverBePrinted'].join('_');
const BIN = join(import.meta.dir, 'bin.ts');

const directory = await mkdtemp(join(tmpdir(), 'billing-process-'));
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

// The key as written, which redaction matches, and as read from the environment with a separator
// between its characters, which redaction cannot: only removing the variable keeps that one out.
const message = `'MARKER ${KEY} ' + [...(process.env.STRIPE_SECRET_KEY ?? 'unset')].join('-')`;

/** An invalid catalog, so the command has returned before a timer of the module fires. */
const late = (failure: string) => `const message = ${message};
setTimeout(() => { ${failure}; }, 20);
export default {};
`;

const cases: [string, Record<string, string>][] = [
  ['a synchronous throw', { 'catalog.ts': `throw new Error(${message});\n` }],
  [
    'a rejected import',
    {
      'catalog.ts': `import './helper.ts';\nexport default {};\n`,
      'helper.ts': `throw new Error(${message});\n`,
    },
  ],
  ['a late unhandled rejection', { 'catalog.ts': late('void Promise.reject(new Error(message))') }],
  ['a late uncaught error', { 'catalog.ts': late('throw new Error(message)') }],
];

const runBin = (catalog: string) =>
  runWithHangGuard([process.execPath, BIN, 'push', '--catalog', catalog], {
    cwd: directory,
    env: { PATH: process.env['PATH'] ?? '', STRIPE_SECRET_KEY: KEY },
  });

test.each(cases)('keeps the key out of both streams after %s', async (name, files) => {
  const folder = join(directory, name.replaceAll(' ', '-'));
  for (const [file, source] of Object.entries(files)) await Bun.write(join(folder, file), source);
  const { stdout, stderr, exitCode } = await runBin(join(folder, 'catalog.ts'));
  const output = `${stdout.toString()}\n${stderr.toString()}`;
  expect(output).toContain('MARKER [key] u-n-s-e-t');
  expect(output).not.toContain(KEY);
  expect(output).not.toContain(KEY.split('').join('-'));
  expect(exitCode).not.toBe(0);
});
