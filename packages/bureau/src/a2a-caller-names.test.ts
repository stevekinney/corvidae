/**
 * The name a remote agent gave itself, as whoever answers its approvals reads it: one line, which
 * sets no direction for the words around it.
 */
import { describe, expect, it } from 'bun:test';

import { A2A_CALL_AUDIT_TYPE, createA2ACallerNames } from './a2a-caller-names';

const RUN = { taskId: 'run-1', createdAt: '2026-11-04T17:00:00.000Z' };

function namesOver(callerName: unknown) {
  return createA2ACallerNames({
    record: async () => RUN as never,
    trail: () => ({
      query: (async () => [{ type: A2A_CALL_AUDIT_TYPE, detail: { callerName } }]) as never,
    }),
  });
}

describe('the name of an A2A caller', () => {
  for (const [named, given, shown] of [
    ['a plain name', 'Nightly planner', 'Nightly planner'],
    ['a name in Arabic', 'مخطط الليل', 'مخطط الليل'],
    ['a joined emoji', 'Night 👩‍💻', 'Night 👩‍💻'],
    ['a name of two lines', ' Nightly\n planner ', 'Nightly planner'],
    ['an override', '\u{202E}rennalp\u{202C} night', 'rennalp night'],
    ['an isolate left open', 'Night\u{2067} planner', 'Night planner'],
    ['direction marks', '\u{200F}Night\u{200E}\u{61C}', 'Night'],
    ['nothing but controls', '\u{202E}\u{2066} ', undefined],
    ['no name', undefined, undefined],
  ] as const) {
    it(`is read without what would reorder the words after it: ${named}`, async () => {
      expect(await namesOver(given).nameOf('run-1')).toBe(shown);
      if (given === undefined) return;
      // The same while the task's first run waits for its record.
      const names = namesOver(undefined);
      const release = names.hold('run-1', given);
      expect(await names.nameOf('run-1')).toBe(shown);
      release();
    });
  }
});
