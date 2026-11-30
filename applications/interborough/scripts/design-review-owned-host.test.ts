import { describe, expect, test } from 'bun:test';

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

describe('waiting for the owned host to be ready', () => {
  test('keeps draining output after the ready line so the host never loses its pipe', async () => {
    const child = Bun.spawn(['bun', '-e', chattyChild], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'inherit',
    });
    await waitForReady(child, /ready/);
    expect(await child.exited).toBe(0);
  });

  test('fails when the host exits before it prints the ready line', async () => {
    const child = Bun.spawn(['bun', '-e', 'console.log("starting")'], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'inherit',
    });
    await expect(waitForReady(child, /ready/)).rejects.toThrow('exited before it was ready');
    await child.exited;
  });
});
