/**
 * COR-3235: "Run now" while the schedule changes. Weft then decides again, under a new run id, and
 * whoever asked is recorded on the run that is started.
 */
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import {
  ALICE,
  BOB,
  type EditorWorld,
  openEditorWorld,
} from './testing/definition-editor-bureau.test-support.ts';

const worlds: EditorWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

/** A memory storage that runs `before` ahead of the next conditional write naming `key`. */
function interrupted() {
  const armed: { key?: string | undefined; before?: (() => Promise<unknown>) | undefined } = {};
  class Interrupted extends MemoryStorage {
    override async conditionalBatch(
      ...parameters: Parameters<MemoryStorage['conditionalBatch']>
    ): ReturnType<MemoryStorage['conditionalBatch']> {
      const { before, key } = armed;
      if (before !== undefined && JSON.stringify(parameters).includes(key!)) {
        armed.before = undefined;
        await before();
      }
      return super.conditionalBatch(...parameters);
    }
  }
  return { armed, storage: new Interrupted() };
}

describe('a schedule run by hand as it changes', () => {
  it('records whoever asked on the run it starts', async () => {
    const { armed, storage } = interrupted();
    const world = await openEditorWorld({ storage });
    worlds.push(world);
    const summary = await world.bureau.schedules.create(
      { agentName: 'writer', input: 'go', spec: '1h', continueChat: true },
      { actor: { principal: ALICE } },
    );
    let changed = false;
    // Another Bureau over the same storage: one engine takes a schedule's changes in turn.
    const other = await openEditorWorld({ storage });
    worlds.push(other);
    armed.key = `schedule:${summary!.id}`;
    armed.before = async () => {
      await other.bureau.schedules.update(
        summary!.id,
        { spec: '2h' },
        { actor: { principal: ALICE } },
      );
      changed = true;
    };

    const fired = await world.bureau.schedules.runNow(summary!.id, { actor: { principal: BOB } });

    expect(changed).toBe(true);
    if (fired?.outcome !== 'started') throw new Error('the run did not start');
    await waitUntil(
      async () => (await world.bureau.durableEngine()!.get(fired.workflowId)) !== null,
    );
    await world.bureau.durableEngine()!.getHandle(fired.workflowId).result();
    const both = { known: true as const, people: [ALICE, BOB].toSorted() };
    expect(await world.bureau.contributorsOf(fired.workflowId)).toEqual(both);
    expect(await world.bureau.contributorsOfContext(fired.workflowId)).toEqual(both);
  });
});
