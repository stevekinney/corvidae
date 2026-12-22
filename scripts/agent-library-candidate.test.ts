import { describe, expect, test } from 'bun:test';

import { sourceShaOf } from './agent-library-candidate.ts';

const head = 'a'.repeat(40);

describe('the source SHA of a local candidate (COR-3240)', () => {
  test('is the commit of a clean tree', () => {
    expect(sourceShaOf(head + '\n', '')).toBe(head);
  });

  test('is refused for a tree with any change, untracked files included', () => {
    for (const status of [' M packages/model-connections/src/index.ts\n', '?? untracked.txt\n']) {
      expect(() => sourceShaOf(head, status)).toThrow('The tree is dirty');
      expect(() => sourceShaOf(head, status)).toThrow(status.trimEnd());
    }
  });
});
