import { describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';
import { createChangeTrackerFixture } from './__test-helpers__/change-tracker-fixture.svelte.ts';

describe('createChangeTracker', () => {
  test('reports clean and changed content synchronously', () => {
    const { tracker, dispose } = createChangeTrackerFixture();

    try {
      tracker.setBaseline('Original content.');
      tracker.setCurrent('Original content.');
      flushSync();
      expect(tracker.hasChanges).toBe(false);

      tracker.setCurrent('Updated content.');
      flushSync();
      expect(tracker.hasChanges).toBe(true);
      expect(tracker.verifyNow()).toBe(true);
    } finally {
      dispose();
    }
  });
});
