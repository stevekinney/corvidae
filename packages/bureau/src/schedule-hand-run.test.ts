/** COR-3235: who pressed "Run now" is noted for the ids made until the press answers, and no more. */
import { describe, expect, it } from 'bun:test';

import { notingPressedRun, pressedRunIdentifiers } from './schedule-hand-run';

describe('noting a run started by hand', () => {
  it('notes nothing made by what the press left running', async () => {
    const noted: string[] = [];
    const next = pressedRunIdentifiers(() => crypto.randomUUID());
    const answered = Promise.withResolvers<void>();
    let afterwards: Promise<string> | undefined;

    const during = await notingPressedRun(
      (runId) => noted.push(runId),
      async () => {
        afterwards = (async () => {
          await answered.promise;
          return next();
        })();
        return next();
      },
    );
    answered.resolve();
    await afterwards;

    expect(noted).toEqual([during]);
  });
});
