/** The cases of a chat message whose store cannot be reached while its run starts. */
import { createAgent, stopWhen } from '@lostgradient/operative';
import { describe, expect, it } from 'bun:test';

import { createMemoryAssetStorage } from '../assets/storage';
import { BureauError } from '../bureau-errors.ts';
import { RunCreationReceiptUnrecordedError } from '../command-ledger';
import { createBureau } from '../create-bureau.ts';
import { cleanups } from './expired-reviews.test-support.ts';
import {
  LOSSES,
  type LosingStore,
  recordsTheReceipt,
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
    const send = (commandId = 'command') =>
      bureau.tasks.start('greeter', 'Hello', {
        contextId: 'thread',
        principal: 'alice',
        commandId,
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
        expect(store.lost).toEqual([how]);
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

    it.each([...LOSSES])('is not told when its receipt is %s once, and runs once', async (how) => {
      const { store, send, calls } = await chat();
      store.lose(how, recordsTheReceipt);
      const task = await send();
      expect(store.lost).toEqual([how]);
      expect(await task.result()).toHaveProperty('content', 'Hi.');
      const again = await send();
      expect(again.id).toBe(task.id);
      expect(calls()).toBe(1);
    });

    it('is told which run began when its receipt is lost twice, not that none did', async () => {
      const { store, send, refusal } = await chat();
      store.lose('refused', recordsTheReceipt);
      store.lose('refused', recordsTheReceipt);
      const error = await refusal();
      expect(error).toBeInstanceOf(RunCreationReceiptUnrecordedError);
      const again = await send();
      expect(again.id).toBe((error as RunCreationReceiptUnrecordedError).runId);
    });

    // Who shapes the chat is written before the save that names the run, and marked after it.
    const recordsWho = () => (written: string) =>
      written.startsWith('bureau-run-contributors:v1:context:');
    const marksWho = () => {
      const names = startWrite('session', namesTheRun);
      let named = false;
      return (written: string): boolean => {
        if (named) return written.startsWith('bureau-run-contributors:v1:context:');
        named = names(written);
        return false;
      };
    };
    it.each([
      ['claim', () => startWrite('claim', namesTheRun)],
      ['contributor', recordsWho],
      ['session', () => startWrite('session', namesTheRun)],
      ['contributor mark', marksWho],
      ['steering', () => startWrite('steering', namesTheRun)],
      ['admission', () => startWrite('admission', namesTheRun)],
      ['workflow', () => startWrite('workflow', namesTheRun)],
    ] as const)(
      'is told each time while the store stays away from the %s write on, with no model call',
      async (_write, picks) => {
        const { store, refusal, calls, send } = await chat();
        store.leave(picks());
        expectUnavailable(await refusal());
        expect(store.away()).toBe(true);
        expectUnavailable(await refusal());
        expect(calls()).toBe(0);

        await store.comeBack();
        // The claim it could not give up is one nobody runs, so the message is a new command.
        const task = await send('again');
        expect(await task.result()).toHaveProperty('content', 'Hi.');
        expect(calls()).toBe(1);
      },
    );
  });
}
