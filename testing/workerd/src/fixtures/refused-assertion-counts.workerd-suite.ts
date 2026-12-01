import { expect, test } from 'bun:test';

test('assertions', () => {
  expect.assertions(1);
});

test('hasAssertions', () => {
  expect.hasAssertions();
});
