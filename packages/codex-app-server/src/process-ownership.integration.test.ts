import { describe, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { waitUntil } from '@lostgradient/testing/wait-until';

import { startFakeClient } from './fake-client.test-support.ts';

const PARENT = new URL('./ownership-parent.test-support.ts', import.meta.url).pathname;

/** The fake App Server processes whose command line carries `marker`. */
function fakesCarrying(marker: string): string[] {
  return execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(marker) && line.includes('fake-app-server'));
}

describe('closing', () => {
  test('ends the child and leaves nothing of its process group', async () => {
    const marker = `marker-${randomUUID()}`;
    const { client } = await startFakeClient({ extraArguments: [marker] });
    expect(fakesCarrying(marker)).toHaveLength(1);
    await client.close();
    expect(fakesCarrying(marker)).toEqual([]);
  });
});

describe('ending the parent', () => {
  test.each(['SIGTERM', 'SIGINT', 'SIGKILL'] as const)(
    'leaves no child behind when the parent takes %s',
    async (signal) => {
      const marker = `marker-${randomUUID()}`;
      const parent = spawn(process.execPath, [PARENT, marker], {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' },
      });
      const exited = new Promise<void>((resolve) => parent.once('close', () => resolve()));
      let output = '';
      parent.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      await waitUntil(() => output.includes('ready'), { message: 'the parent to be ready' });
      expect(fakesCarrying(marker)).toHaveLength(1);

      parent.kill(signal);
      await exited;
      await waitUntil(() => fakesCarrying(marker).length === 0, {
        message: `the fake to end after the parent took ${signal}`,
      });
    },
  );
});
