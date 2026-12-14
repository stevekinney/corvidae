/**
 * Every scenario here ends a real parent or client and inspects the process table, so each runs at
 * module scope (see `scenario.test-support.ts`) and reports from a test of the same name.
 */
import { runWithHangGuard, spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';

import { reportScenarios, scenario } from './scenario.test-support.ts';
import { fakeEnvironment } from './test-environment-configuration.ts';

const PARENT = new URL('./ownership-parent.test-support.ts', import.meta.url).pathname;

/** How many processes have a command line that carries both `marker` and `required`. */
async function countProcesses(marker: string, required = ''): Promise<number> {
  const table = await runWithHangGuard(['ps', '-axo', 'pid=,command=']);
  return table.stdout
    .toString()
    .split('\n')
    .filter((line) => line.includes(marker) && line.includes(required)).length;
}

await scenario('closing ends the child and every process in its group', async ({ start }) => {
  const marker = `marker-${randomUUID()}`;
  const { client } = await start({ extraArguments: [marker] });
  await client.request('fake/spawn-descendant', { marker: `descendant-${marker}` });
  expect(await countProcesses(marker)).toBe(2);
  await client.close();
  await waitUntil(async () => (await countProcesses(marker)) === 0, {
    message: 'the child and its descendant to end',
  });
});

await scenario(
  'closing kills a group member that ignores SIGTERM after the leader has ended',
  async ({ start }) => {
    const marker = `marker-${randomUUID()}`;
    const { client } = await start({ extraArguments: [marker] });
    await client.request('fake/spawn-descendant', {
      marker: `descendant-${marker}`,
      ignoreTerm: true,
    });
    await client.close();
    // `close` has returned: the leader ended on its closed input, and the stubborn member with it.
    expect(await countProcesses(marker)).toBe(0);
  },
);

for (const signal of ['SIGTERM', 'SIGINT', 'SIGKILL'] as const) {
  await scenario(`ending the parent with ${signal} leaves no child behind`, async () => {
    const marker = `marker-${randomUUID()}`;
    const parent = spawnWithHangGuard([process.execPath, PARENT, marker], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'inherit',
      env: fakeEnvironment(),
    });
    let output = '';
    const decoder = new TextDecoder();
    const reading = (async () => {
      for await (const chunk of parent.stdout) output += decoder.decode(chunk);
    })();
    await waitUntil(() => output.includes('ready'), { message: 'the parent to be ready' });
    // The parent's own command line carries the marker too; the fake is the one to watch.
    expect(await countProcesses(marker, 'fake-app-server')).toBe(1);

    parent.kill(signal);
    await parent.exited;
    await reading;
    await waitUntil(async () => (await countProcesses(marker, 'fake-app-server')) === 0, {
      message: `the fake to end after the parent took ${signal}`,
    });
  });
}

reportScenarios();
