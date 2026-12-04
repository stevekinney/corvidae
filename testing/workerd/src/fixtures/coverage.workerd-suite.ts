import { expect, test } from 'bun:test';

import { calledFunction, neverCalledFunction } from './coverage-subject.ts';

// Referencing the second function keeps it in the bundle without calling it.
const subject = { calledFunction, neverCalledFunction };

test('calls one function of the subject', () => {
  expect(subject.calledFunction(2)).toBe(5);
  expect(typeof subject.neverCalledFunction).toBe('function');
});
