import { describe, expect, test } from 'bun:test';

import { filePatches, instructionPatch } from './audit-diff.ts';

test('a change to a file is a patch under its name for each stretch, with the lines left out', () => {
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
  const after = lines.with(4, 'changed five').with(17, 'changed eighteen');
  const patches = filePatches('docs.md', lines.join('\n'), after.join('\n'));
  expect(patches.map(({ skipped }) => skipped)).toEqual([1, 6]);
  expect(patches[1]!.patch).toBe(
    [
      '--- docs.md',
      '+++ docs.md',
      '@@ -15,6 +15,6 @@',
      ' line 15',
      ' line 16',
      ' line 17',
      '-line 18',
      '+changed eighteen',
      ' line 19',
      ' line 20',
      '',
    ].join('\n'),
  );
  expect(filePatches('docs.md', 'same\n', 'same')).toEqual([]);
});

describe('the patch of a change to an agent’s instructions', () => {
  test('keeps the lines that did not change as context around the ones that did', () => {
    const before = [
      'You handle refund requests and order questions.',
      'Always answer within two sentences.',
      'Escalate refunds over $100 to a person.',
    ].join('\n');
    const after = [
      'You handle refund requests and order questions.',
      'Answer in as many sentences as the question needs, and',
      'link the order page whenever an order number appears.',
      'Escalate refunds over $100 to a person.',
    ].join('\n');
    expect(instructionPatch(before, after)).toBe(
      [
        '--- a/instructions.md',
        '+++ b/instructions.md',
        '@@ -1,3 +1,4 @@',
        ' You handle refund requests and order questions.',
        '-Always answer within two sentences.',
        '+Answer in as many sentences as the question needs, and',
        '+link the order page whenever an order number appears.',
        ' Escalate refunds over $100 to a person.',
        '',
      ].join('\n'),
    );
  });

  test('is nothing when the two read the same, and handles an empty side', () => {
    expect(instructionPatch('same\n', 'same')).toBeUndefined();
    expect(instructionPatch('', 'new\n')).toContain('+new');
    expect(instructionPatch('old', '')).toContain('-old');
  });

  test('numbers a hunk past an unchanged stretch from where it starts in each text', () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
    const changed = lines.map((line, index) => (index === 9 ? 'line ten' : line));
    expect(instructionPatch(lines.join('\n'), changed.join('\n'))).toContain('@@ -7,6 +7,6 @@');
  });

  test('a pair too long to compare is every old line removed and every new line added', () => {
    const big = Array.from({ length: 2100 }, (_, index) => `a${index}`).join('\n');
    const other = Array.from({ length: 2100 }, (_, index) => `b${index}`).join('\n');
    const patch = instructionPatch(big, other) ?? '';
    expect(patch.split('\n').filter((line) => line.startsWith('-a'))).toHaveLength(2100);
    expect(patch.split('\n').filter((line) => line.startsWith('+b'))).toHaveLength(2100);
  });
});
