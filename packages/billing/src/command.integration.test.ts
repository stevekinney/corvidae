/**
 * The command in its own process, where a catalog module shares the process with the key and can
 * fail in ways nothing around the command catches. None of these catalogs reaches Stripe.
 */

import { runWithHangGuard } from '@lostgradient/testing/hang-guard';
import { afterAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processEnvironment } from './environment-configuration.ts';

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
      // Nothing awaits it, and the catalog is invalid, so the command has returned by then.
      'catalog.ts': `void import('./helper.ts');\nexport default {};\n`,
      'helper.ts': `throw new Error(${message});\n`,
    },
  ],
  ['a late unhandled rejection', { 'catalog.ts': late('void Promise.reject(new Error(message))') }],
  ['a late uncaught error', { 'catalog.ts': late('throw new Error(message)') }],
];

/** What the command printed and exited with, given a catalog made of these files. */
async function runBin(name: string, files: Record<string, string>) {
  const folder = join(directory, name.replaceAll(' ', '-'));
  for (const [file, source] of Object.entries(files)) await Bun.write(join(folder, file), source);
  const { stdout, stderr, exitCode } = await runWithHangGuard(
    [process.execPath, BIN, 'push', '--catalog', join(folder, 'catalog.ts')],
    { cwd: directory, env: { PATH: processEnvironment()['PATH'] ?? '', STRIPE_SECRET_KEY: KEY } },
  );
  return { output: `${stdout.toString()}\n${stderr.toString()}`, exitCode };
}

// Started outside the tests, so no test's clock pays for a process to boot.
const runs = await Promise.all(
  cases.map(async ([name, files]) => [name, await runBin(name, files)] as const),
);

test.each(runs)('keeps the key out of both streams after %s', (_name, { output, exitCode }) => {
  expect(output).toContain('MARKER [key] u-n-s-e-t');
  expect(output).not.toContain(KEY);
  expect(output).not.toContain(KEY.split('').join('-'));
  expect(exitCode).not.toBe(0);
});
