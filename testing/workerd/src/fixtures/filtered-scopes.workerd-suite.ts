import { afterAll, describe, expect, test } from 'bun:test';

// Cleanup the first group leaves behind, read by the second group to show the order hooks ran in.
const closed: string[] = [];

describe('first', () => {
  afterAll(() => {
    closed.push('first');
  });
  test('selected', () => {
    expect(closed).toEqual([]);
  });
  test('excluded', () => {
    expect(closed).toEqual([]);
  });
});

describe('second', () => {
  test('sees the first group closed', () => {
    expect(closed).toEqual(['first']);
  });
});
