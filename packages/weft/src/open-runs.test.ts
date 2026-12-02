import { describe, expect, test } from 'bun:test';

import { hasOpenRuns } from './open-runs.test-support.ts';

describe('hasOpenRuns', () => {
  test('counts a pending run as open', async () => {
    const open = await hasOpenRuns(async (filter) => ({
      items: filter.status.includes('pending') ? [{ id: 'run' }] : [],
    }));
    expect(open).toBe(true);
  });

  test('counts a running run as open', async () => {
    const open = await hasOpenRuns(async (filter) => ({
      items: filter.status.includes('running') ? [{ id: 'run' }] : [],
    }));
    expect(open).toBe(true);
  });

  test('is false when no run is open', async () => {
    expect(await hasOpenRuns(async () => ({ items: [] }))).toBe(false);
  });
});
