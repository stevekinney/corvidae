import { expect, test } from 'bun:test';

import { outcomeOf, rejectionOf, rethrow, spawnWithHangGuard } from '@lostgradient/testing';

import { waitForReady } from './design-review-owned-host.ts';

/** A child that prints `ready`, pauses, then keeps writing far more than a pipe buffer holds. */
const chattyChild = `
process.stdout.on('error', () => process.exit(2));
console.log('ready');
await Bun.sleep(200);
const line = 'x'.repeat(1023) + '\\n';
for (let index = 0; index < 512; index++) {
  await new Promise((resolve) => process.stdout.write(line, resolve));
}
process.exit(0);
`;

// The real processes start at module scope, off Bun's per-test clock; each test rethrows its own.
const drainsAfterReady = await outcomeOf(async () => {
  const child = spawnWithHangGuard(['bun', '-e', chattyChild], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  await waitForReady(child, /ready/);
  expect(await child.exited).toBe(0);
});

const exitsBeforeReady = await outcomeOf(async () => {
  const child = spawnWithHangGuard(['bun', '-e', 'console.log("starting")'], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const reason = await rejectionOf(waitForReady(child, /ready/));
  expect(reason).toBeInstanceOf(Error);
  expect((reason as Error).message).toContain('exited before it was ready');
  await child.exited;
});

test('keeps draining output after the ready line so the host never loses its pipe', () => {
  rethrow(drainsAfterReady);
});

test('fails when the host exits before it prints the ready line', () => {
  rethrow(exitsBeforeReady);
});
