/** COR-3671: which of the two texts of a wait a reader is given, and what a failed read gives away. */
import { principalFromApiKey, type Principal } from '@lostgradient/backchannel';
import { ANONYMOUS_LOCAL_OWNER, type RunWorker } from '@lostgradient/bureau';
import { describe, expect, test } from 'bun:test';

import { createRunWorkerView } from './worker-run-view.ts';
import type { WorkerWait } from './worker-words.ts';

const LABEL = 'Studio desktop';
const START = "Start the Worker on Interborough's computer.";
const WORKER: RunWorker = {
  installationId: 'the-installation',
  connection: 'openai',
  billing: 'api-key',
};
const mine: Principal = {
  ...principalFromApiKey({ subject: 'whoever', scopes: [] }),
  method: 'unauthenticated-local',
};
const key = principalFromApiKey({ subject: 'whoever', scopes: [] });

/** What `principal` is told of a run on {@link WORKER}, which the one local person paired. */
const described = (
  principal: Principal,
  { wait, worker = WORKER }: { wait?: WorkerWait; worker?: RunWorker } = {},
  pairedBy = async (): Promise<{ owner: string; label: string } | undefined> => ({
    owner: ANONYMOUS_LOCAL_OWNER,
    label: LABEL,
  }),
) => createRunWorkerView({ pairedBy, waitOf: async () => wait })(principal, 'a-run', worker);

describe('a wait', () => {
  const offline = { reason: 'worker-offline', code: 'waiting-offline' } as const;
  test.each([
    [
      { ...offline, startable: true },
      'Waiting for its Worker to start. Nothing has been sent.',
      `Waiting for ${LABEL}. ${START} Nothing has been sent.`,
    ],
    [
      { reason: 'worker-busy', code: 'waiting-busy', startable: false },
      'Waiting for its Worker to finish other work. Nothing has been sent.',
      `Waiting for ${LABEL} to finish other work. Nothing has been sent.`,
    ],
    [
      { reason: 'worker-offline', code: 'waiting-lost', startable: true },
      'Its Worker disconnected during this step. The request may have been sent.',
      `${LABEL} disconnected during this step. The request may have been sent. ${START}`,
    ],
    [
      { reason: 'worker-busy', code: 'waiting-lost', startable: false },
      'Its Worker disconnected during this step. The request may have been sent.',
      `${LABEL} disconnected during this step. The request may have been sent.`,
    ],
  ] satisfies [WorkerWait, string, string][])('%o', async (wait, everyone, owners) => {
    const { reason } = wait;
    expect(await described(mine, { wait })).toEqual({
      worker: { ...WORKER, label: LABEL },
      waiting: { reason, message: owners },
    });
    expect(await described(key, { wait })).toEqual({ waiting: { reason, message: everyone } });
  });

  test('names nobody when who paired the Worker can’t be read, or its row is gone', async () => {
    const wait = { ...offline, startable: true };
    const worker = { ...WORKER, reason: 'worker-refused' };
    const nobodys = {
      waiting: {
        reason: 'worker-offline',
        message: 'Waiting for its Worker to start. Nothing has been sent.',
      },
    } as const;
    const failing = async () => {
      throw new Error('The storage is away.');
    };
    for (const pairedBy of [failing, async () => undefined])
      expect(await described(mine, { wait, worker }, pairedBy)).toEqual(nobodys);
  });
});

test('a reason this build doesn’t know changes no message', async () => {
  const told = await described(mine, { worker: { ...WORKER, reason: 'worker-of-a-later-host' } });
  expect(told).toEqual({ worker: { ...WORKER, label: LABEL }, waiting: undefined });
});
