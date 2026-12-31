/** Whose a content of a workflow file is after two saves that overlap, by the order of their steps. */
import { expect, it } from 'bun:test';

import type { RunStarter } from './run-starter';
import { createWorkflowFileStarters } from './workflow-file-starter';

const CONTENT = { title: null, trigger: { kind: 'manual' }, steps: [] } as never;

/** The records of one workflow, on a clock a test sets. */
function records() {
  const clock = { now: 0 };
  const starters = createWorkflowFileStarters({ now: () => clock.now });
  return {
    read: () => starters.read('made', CONTENT),
    begin(at: number, by: RunStarter | undefined) {
      clock.now = at;
      return starters.save('made', CONTENT, by);
    },
  };
}

for (const [first, second] of [
  ['a2a', 'api-key'],
  ['api-key', 'a2a'],
] as const) {
  it(`stays a key’s when a save by ${first} ends after one by ${second}`, async () => {
    const { begin, read } = records();
    const endFirst = await begin(10, first);
    const endSecond = await begin(20, second);
    await endSecond();
    await endFirst();
    expect(await read()).toMatchObject({ startedBy: 'api-key' });
  });
}

it('has been a key’s since the first of two saves that overlap', async () => {
  const { begin, read } = records();
  const endFirst = await begin(10, 'api-key');
  // A person takes the record away in between: once for the save on its way, and once more.
  for (const at of [11, 12]) await (await begin(at, undefined))();
  expect(await read()).toBeUndefined();
  const endSecond = await begin(30, 'api-key');
  expect(await read()).toMatchObject({ at: 30 });
  await endFirst();
  expect(await read()).toEqual({ startedBy: 'api-key', at: 10 });
  await endSecond();
  expect(await read()).toEqual({ startedBy: 'api-key', at: 10 });
});

it('stays a key’s after a person’s save while the file of a second key may still come', async () => {
  for (const stopped of [0, 1]) {
    const { begin, read } = records();
    const ends = [await begin(10, 'api-key'), await begin(20, 'api-key')];
    // The host of the other key stops, so its save never ends.
    await ends[1 - stopped]!();
    await (
      await begin(30, undefined)
    )();
    expect(await read()).toEqual({ startedBy: 'api-key', at: 10 });
  }
});

it('is a person’s after their save, once two saves of keys that overlap have both ended', async () => {
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const { begin, read } = records();
    const ends = [await begin(10, 'api-key'), await begin(20, 'api-key')];
    for (const one of order) await ends[one]!();
    expect(await read()).toEqual({ startedBy: 'api-key', at: 10 });
    await (
      await begin(30, undefined)
    )();
    expect(await read()).toBeUndefined();
  }
});

it('is a person’s after their save, once the key’s save before it has ended', async () => {
  const { begin, read } = records();
  await (
    await begin(10, 'api-key')
  )();
  await (
    await begin(20, undefined)
  )();
  expect(await read()).toBeUndefined();
});
