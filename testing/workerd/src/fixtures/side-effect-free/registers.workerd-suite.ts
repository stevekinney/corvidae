import { expect, test } from 'bun:test';

test('registers although its package declares no side effects', () => {
  expect(1).toBe(1);
});
