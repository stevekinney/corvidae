import { describe, expect, test } from 'bun:test';

import {
  compareWithAllowlist,
  filesWithoutReason,
  readsToolResultContent,
} from './check-tool-result-payload-reads';

describe('tool-result payload readers (COR-792)', () => {
  test('counts a read of toolResult.content, or of result.content beside a tool-result type', () => {
    expect(readsToolResultContent('const value = message.toolResult?.content;')).toBe(true);
    expect(
      readsToolResultContent('function f(result: ToolResult) { return result.content; }'),
    ).toBe(true);
    expect(readsToolResultContent('const text = result.content; // a run result')).toBe(false);
    expect(readsToolResultContent('const parts = toolResult.parts;')).toBe(false);
  });

  test('reports a reader with no entry and an entry with no reader', () => {
    expect(
      compareWithAllowlist(['a.ts', 'b.ts'], { 'b.ts': 'handles parts', 'c.ts': 'gone' }),
    ).toEqual({ unlisted: ['a.ts'], stale: ['c.ts'] });
  });

  test('an entry needs a reason longer than 20 characters', () => {
    expect(
      filesWithoutReason({ 'a.ts': 'twenty-one characters', 'b.ts': 'exactly twenty chars' }),
    ).toEqual(['b.ts']);
  });
});
