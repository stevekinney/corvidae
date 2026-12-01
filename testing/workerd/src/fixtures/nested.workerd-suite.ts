import { describe, expect, test } from 'bun:test';

describe('outer', () => {
  describe('inner', () => {
    test('leaf', () => {
      expect(1).toBe(1);
    });
  });
  test('sibling', () => {
    expect(2).toBe(2);
  });
});

test('root level', () => {
  expect(3).toBe(3);
});
