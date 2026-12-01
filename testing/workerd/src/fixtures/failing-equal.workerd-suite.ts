import { expect, test } from 'bun:test';

test('fails with a diff', () => {
  expect({ value: 1 }).toEqual({ value: 2 });
});
