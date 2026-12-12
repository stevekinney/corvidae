import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { waitUntil } from '@lostgradient/testing/wait-until';

import { startFakeClient } from './fake-client.test-support.ts';

const PARENT = new URL('./ownership-parent.test-support.ts', import.meta.url).pathname;

/** The processes whose command line carries `marker`. */
function processesCarrying(marker: string): string[] {
  return execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(marker));
}

describe('closing', () => {
  test('ends the child and every process in its group', async () => {
    const marker = `marker-${randomUUID()}`;
    const descendant = `descendant-${marker}`;
    const { client } = await startFakeClient({ extraArguments: [marker] });
    await client.request('fake/spawn-descendant', { marker: descendant });
    expect(processesCarrying(marker)).toHaveLength(2);
    await client.close();
    await waitUntil(() => processesCarrying(marker).length === 0, {
      message: 'the child and its descendant to end',
    });
  });
});

describe('ending the parent', () => {
  test.each(['SIGTERM', 'SIGINT', 'SIGKILL'] as const)(
    'leaves no child behind when the parent takes %s',
    async (signal) => {
      const marker = `marker-${randomUUID()}`;
      const parent = spawnWithHangGuard([process.execPath, PARENT, marker], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'inherit',
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' },
      });
      let output = '';
      const decoder = new TextDecoder();
      const reading = (async () => {
        for await (const chunk of parent.stdout) output += decoder.decode(chunk);
      })();
      await waitUntil(() => output.includes('ready'), { message: 'the parent to be ready' });
      // The parent's own command line carries the marker too; the fake is the one to watch.
      const fakes = (): string[] =>
        processesCarrying(marker).filter((line) => line.includes('fake-app-server'));
      expect(fakes()).toHaveLength(1);

      parent.kill(signal);
      await parent.exited;
      await reading;
      await waitUntil(() => fakes().length === 0, {
        message: `the fake to end after the parent took ${signal}`,
      });
    },
  );
});
