import { describe, expect, test } from 'bun:test';

import { materializeToolResult } from '../../src/protocol';

describe('tool protocol materialization normalization edge cases', () => {
  test('normalizeJSONValue abandons an oversized traversal instead of walking it', () => {
    // A legitimate sparse array — no Proxy needed. Its length is a valid array length, so the
    // array-length cap accepts it; only the traversal budget stops the walk.
    const huge: any[] = Array.from({ length: 2_000_000 });
    huge[0] = 1n; // forces JSON.stringify to throw, so the last-resort path is reached
    Object.defineProperty(huge, 'join', {
      value: () => {
        throw new RangeError('simulated engine cycle overflow');
      },
    });

    const result = materializeToolResult({
      callId: 'c6-oversized-traversal',
      outcome: 'success',
      content: huge as unknown,
    });

    expect(result.content).toBe('[unstringifiable]');
  });
});
