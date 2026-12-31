/** The cases of a chat message whose store cannot be reached while its run starts. */
import { createAgent, stopWhen } from '@lostgradient/operative';
import { describe, expect, it } from 'bun:test';

import { createMemoryAssetStorage } from '../assets/storage';
import { BureauError } from '../bureau-errors.ts';
import { createBureau } from '../create-bureau.ts';
import { cleanups } from './expired-reviews.test-support.ts';
import {
  LOSSES,
  type LosingStore,
  START_WRITES,
  startWrite,
  type StartWrite,
} from './lost-store.test-support.ts';

const namesTheRun = (written: string): boolean => written.includes('"lastRunId"');

/** A chat has no retry of its own: its caller is told, and sends the same command again. */
export function describeLostStoreAtChatStart(
  name: string,
  open: () => LosingStore | Promise<LosingStore>,
): void {
  async function chat() {
    const store = await open();
    let calls = 0;
    const bureau = await createBureau({
      agents: {
        greeter: createAgent({
          generate: async () => {
            calls += 1;
            return { content: 'Hi.', toolCalls: [] };
          },
          stopWhen: stopWhen.noToolCalls(),
        }),
      },
      storage: store.storage,
      durable: true,
      maintenance: 'manual',
      assets: { storage: createMemoryAssetStorage() },
      onDiagnostic: () => undefined,
    });
    cleanups.push(() => bureau.dispose());
    const send = () =>
      bureau.tasks.start('greeter', 'Hello', {
        contextId: 'thread',
        principal: 'alice',
        commandId: 'command',
        origin: { kind: 'chat' },
      });
    const refusal = () =>
      send().then(
        () => undefined,
        (error: unknown) => error,
      );
    return { store, send, refusal, calls: () => calls };
  }

  function expectUnavailable(error: unknown): void {
    expect(error).toBeInstanceOf(BureauError);
    expect(error).toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
      cause: { code: 'STORAGE_UNAVAILABLE' },
    });
  }

  describe(`a chat message whose run loses its store, on ${name}`, () => {
    // The answer to a claim that landed is the one loss a repeat does not get past.
    const cases = LOSSES.flatMap((how) =>
      START_WRITES.filter((write) => how !== 'landed' || write !== 'claim').map(
        (write): [StartWrite, (typeof LOSSES)[number]] => [write, how],
      ),
    );

    it.each(cases)(
      'is told when the %s write is %s, and runs once when sent again',
      async (write, how) => {
        const { store, send, refusal, calls } = await chat();
        store.lose(how, startWrite(write, namesTheRun));
        expectUnavailable(await refusal());
        expect(store.lost).toHaveLength(1);
        expect(calls()).toBe(0);

        const task = await send();
        expect(await task.result()).toHaveProperty('content', 'Hi.');
        const again = await send();
        expect(again.id).toBe(task.id);
        expect(calls()).toBe(1);
      },
    );

    it('is told when the answer to its claim is lost, and a repeat starts no second run', async () => {
      const { store, send, refusal, calls } = await chat();
      store.lose('landed', startWrite('claim', namesTheRun));
      expectUnavailable(await refusal());
      const first = await send();
      const second = await send();
      expect(second.id).toBe(first.id);
      expect(calls()).toBe(0);
    });

    it('is told each time while the store stays away, with no model call', async () => {
      const { store, refusal, send, calls } = await chat();
      store.leave(startWrite('claim', namesTheRun));
      expectUnavailable(await refusal());
      expectUnavailable(await refusal());
      expect(calls()).toBe(0);

      store.comeBack();
      const task = await send();
      expect(await task.result()).toHaveProperty('content', 'Hi.');
      expect(calls()).toBe(1);
    });
  });
}
