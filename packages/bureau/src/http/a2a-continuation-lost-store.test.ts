/** What becomes of an A2A task when its store cannot be reached while the task's next run starts. */
import { afterEach, expect, it } from 'bun:test';

import { cleanUp, COMPLETED, openServed, taskIn } from '../testing/expired-reviews.test-support.ts';
import { describeLostLaunch } from '../testing/lost-launch.test-support.ts';
import {
  describeLostStoreAtTaskStart,
  openLosingSqlite,
} from '../testing/lost-store.test-support.ts';

afterEach(cleanUp);

describeLostStoreAtTaskStart('SQLite', openLosingSqlite);
describeLostLaunch('SQLite', openLosingSqlite);

it('tells the sender of a first message so, and takes the message when it is sent again', async () => {
  const store = openLosingSqlite();
  let calls = 0;
  const served = await openServed({
    storage: store.storage,
    generate: async () => {
      calls += 1;
      return { content: 'Hi.', toolCalls: [] };
    },
  });
  const send = () =>
    served.rpc('SendMessage', {
      message: { messageId: 'first', role: 'ROLE_USER', parts: [{ text: 'Hello' }] },
    });
  store.lose('refused', (written) => written.startsWith('command-ledger:v1:entry:'));

  const refused = await send();
  expect(refused.error).toMatchObject({
    code: -32603,
    message: 'The request to start a run could not reach the store.',
  });
  expect(calls).toBe(0);

  const taken = await send();
  await taskIn(served, taken.result.task.id, COMPLETED);
  expect(calls).toBe(1);
});
