/**
 * How the Access tab sends one save (COR-3748): a save refused for its revision alone is sent once
 * more with the revision as it is now, while the person is still there; every other refusal, and a
 * second one, is theirs to see.
 */
import { rejectionOf } from '@lostgradient/testing';
import { HttpClientError } from '@lostgradient/weft/client';
import { describe, expect, test } from 'bun:test';

import { AccessSaves, type AgentStanding } from './agent-access-save.svelte.ts';

/** The fault a refused save rejects with, as the client gives it. */
const refusal = (currentRevision: string): Error =>
  new HttpClientError(409, 'The agent file changed on disk.', {
    faultCode: 'StaleRevision',
    data: { weftCode: 'StaleRevision', currentRevision },
  });

/** A save over `hash-1` at revision 1 whose attempts are refused with `refusals`, then accepted. */
function saving(refusals: readonly unknown[], now: Partial<AgentStanding> = {}) {
  const sent: (number | null | undefined)[] = [];
  let reads = 0;
  const left = [...refusals];
  const saves = new AccessSaves();
  return {
    saves,
    sent,
    reads: () => reads,
    save: {
      expectedHash: 'hash-1',
      revision: 1 as number | null | undefined,
      send: async (revision: number | null | undefined) => {
        sent.push(revision);
        const refused = left.shift();
        if (refused !== undefined) throw refused;
        return 'saved';
      },
      read: async (): Promise<AgentStanding> => {
        reads += 1;
        return { hash: 'hash-1', revision: 3, ...now };
      },
    },
  };
}

describe('a save of the Access tab', () => {
  test('that is accepted is sent once', async () => {
    const { saves, save, sent, reads } = saving([]);
    expect(await saves.send(save)).toBe('saved');
    expect([sent, reads()]).toEqual([[1], 0]);
  });

  test('that is refused for its revision alone is sent again over the revision as it is now', async () => {
    const { saves, save, sent } = saving([refusal('hash-1')]);
    expect(await saves.send(save)).toBe('saved');
    expect(sent).toEqual([1, 3]);
  });

  test('is sent again at most once', async () => {
    const second = refusal('hash-1');
    const { saves, save, sent } = saving([refusal('hash-1'), second]);
    expect(await rejectionOf(saves.send(save))).toBe(second);
    expect(sent).toEqual([1, 3]);
  });

  test('is not sent again when the refusal names other content', async () => {
    const refused = refusal('hash-2');
    const { saves, save, sent, reads } = saving([refused]);
    expect(await rejectionOf(saves.send(save))).toBe(refused);
    expect([sent, reads()]).toEqual([[1], 0]);
  });

  test('is not sent again when the agent holds other content by the time it is read', async () => {
    const refused = refusal('hash-1');
    const { saves, save, sent } = saving([refused], { hash: 'hash-2' });
    expect(await rejectionOf(saves.send(save))).toBe(refused);
    expect(sent).toEqual([1]);
  });

  test('is not sent again after any other failure, when it named no revision, or when the agent cannot be read', async () => {
    const down = new Error('down');
    const failed = saving([down]);
    expect(await rejectionOf(failed.saves.send(failed.save))).toBe(down);
    expect(failed.sent).toEqual([1]);

    const refused = refusal('hash-1');
    const unnamed = saving([refused]);
    const save = { ...unnamed.save, revision: undefined };
    expect(await rejectionOf(unnamed.saves.send(save))).toBe(refused);
    expect(unnamed.sent).toEqual([undefined]);

    const unread = saving([refused]);
    const unreadable = { ...unread.save, read: () => Promise.reject(down) };
    expect(await rejectionOf(unread.saves.send(unreadable))).toBe(refused);
    expect(unread.sent).toEqual([1]);
    expect(unread.saves.waitsToSend).toBe(false);
  });

  test('is not sent again once the page was left, before the refusal or while the agent is read', async () => {
    const refused = refusal('hash-1');
    for (const leaveIn of ['send', 'read'] as const) {
      const { saves, save, sent } = saving([refused]);
      const leaving = {
        ...save,
        [leaveIn]: async (revision: number | null | undefined) => {
          window.dispatchEvent(new window.Event('pagehide'));
          return leaveIn === 'send' ? save.send(revision) : save.read();
        },
      };
      expect(await rejectionOf(saves.send(leaving as typeof save))).toBe(refused);
      expect(sent, leaveIn).toEqual([1]);
    }
  });

  test('waits to be sent while the agent is read, so leaving is asked about', async () => {
    const { saves, save } = saving([refusal('hash-1')]);
    const reading = Promise.withResolvers<AgentStanding>();
    const asked = Promise.withResolvers<void>();
    const sending = saves.send({
      ...save,
      read: () => {
        asked.resolve();
        return reading.promise;
      },
    });
    expect(saves.waitsToSend).toBe(false);
    await asked.promise;
    expect(saves.waitsToSend).toBe(true);
    reading.resolve({ hash: 'hash-1', revision: 3 });
    expect(await sending).toBe('saved');
    expect(saves.waitsToSend).toBe(false);
  });
});
