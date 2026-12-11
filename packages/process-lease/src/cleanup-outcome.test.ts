import { describe, expect, test } from 'bun:test';

import { cleanupOutcomeOf } from './cleanup-outcome.ts';
import { OwnedProcessGroupUnverifiedError } from './owned-process-group.ts';
import { OwnedProcessLeaseError, type OwnedProcessLeaseFailure } from './owned-process-lease.ts';

describe('cleanupOutcomeOf', () => {
  test('a retirement that verified a recorded group gone is complete', async () => {
    expect(await cleanupOutcomeOf(Promise.resolve({ processGroup: 4242 }))).toBe('complete');
  });

  test('a retirement that resolved with nothing verified is unknown, never complete', async () => {
    expect(await cleanupOutcomeOf(Promise.resolve({ processGroup: undefined }))).toBe('unknown');
  });

  const failures: readonly [OwnedProcessLeaseFailure, 'incomplete' | 'unknown'][] = [
    ['did-not-exit', 'incomplete'],
    ['budget-expired', 'incomplete'],
    ['ownership-changed', 'unknown'],
    ['reused-process', 'unknown'],
    ['unverified', 'unknown'],
  ];
  for (const [failure, expected] of failures) {
    test(`a ${failure} failure is ${expected}`, async () => {
      const error = new OwnedProcessLeaseError(failure, 'text a caller never reads');
      expect(await cleanupOutcomeOf(Promise.reject(error))).toBe(expected);
    });
  }

  test('an unverified process group is unknown', async () => {
    const error = new OwnedProcessGroupUnverifiedError('Could not retire the owned process group.');
    expect(await cleanupOutcomeOf(Promise.reject(error))).toBe('unknown');
  });

  test('the class decides, not the message: a plain error with a recognized sentence is unknown', async () => {
    for (const message of [
      'Owned cleanup budget expired.',
      'Owned process group did not exit.',
      'Process ownership changed during cleanup.',
    ]) {
      expect(await cleanupOutcomeOf(Promise.reject(new Error(message)))).toBe('unknown');
    }
  });

  test('a rejection that is not an error at all is unknown', async () => {
    for (const reason of ['did-not-exit', undefined, null, 7, { failure: 'did-not-exit' }]) {
      // oxlint-disable-next-line prefer-promise-reject-errors
      expect(await cleanupOutcomeOf(Promise.reject(reason))).toBe('unknown');
    }
  });
});
