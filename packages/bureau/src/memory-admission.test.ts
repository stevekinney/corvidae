import { describe, expect, it } from 'bun:test';

import {
  admitOwnMemoryOnly,
  admitWhileShared,
  createSharedMemoryAdmission,
} from './memory-admission';
import type { RunContributors } from './run-contributors';

const known = (...people: string[]): RunContributors => ({ known: true, people });
const stored = (runId: string) => ({ runId, source: 'conversation' }) as const;

describe('what a run of a shared workspace recalls', () => {
  it('is only what people already on its record shaped', async () => {
    const records: Record<string, RunContributors> = {
      now: known('a', 'b'),
      both: known('a', 'b'),
      other: known('a', 'c'),
      lost: { known: false },
    };
    const admit = createSharedMemoryAdmission(async (runId) => records[runId]!, 'now');

    expect(await admit(stored('both'))).toBe(true);
    expect(await admit(stored('other'))).toBe(false);
    expect(await admit(stored('lost'))).toBe(false);
  });

  it('is nothing a run stored when the run’s own people are not known', async () => {
    const admit = createSharedMemoryAdmission(async () => ({ known: false }), 'now');

    expect(await admit(stored('both'))).toBe(false);
  });

  it('admits only a person’s own for a run with no identifier', async () => {
    const admit = createSharedMemoryAdmission(async () => known(), undefined);

    expect(await admit(stored('theirs'))).toBe(false);
    expect(await admit({ source: 'operator' })).toBe(true);
  });

  it('judges a memory whose run has no record on the people kept with it, and no other', async () => {
    const admit = createSharedMemoryAdmission(
      async (runId) => (runId === 'now' ? known('a') : { known: false }),
      'now',
    );
    const kept = (shapedBy: unknown) => admit({ ...stored('gone'), metadata: { shapedBy } });

    expect(await kept(['a'])).toBe(true);
    expect(await kept(['a', 'b'])).toBe(false);
    expect(await kept('a')).toBe(false);
    expect(await kept(undefined)).toBe(false);
  });

  it('includes what a person wrote themselves, and nothing else no run stored', async () => {
    const admit = createSharedMemoryAdmission(async () => known('a'), 'now');

    expect(await admit({ source: 'operator' })).toBe(true);
    expect(await admit({ source: 'derived' })).toBe(false);
  });

  it('does not grow when someone joins the run after its first recall', async () => {
    const records: Record<string, RunContributors> = { now: known('a'), theirs: known('b') };
    const admit = createSharedMemoryAdmission(async (runId) => records[runId]!, 'now');
    expect(await admit(stored('theirs'))).toBe(false);

    records['now'] = known('a', 'b');

    expect(await admit(stored('theirs'))).toBe(false);
    // As after a restart, which composes the run's admission again.
    const composedAgain = createSharedMemoryAdmission(async (runId) => records[runId]!, 'now');
    expect(await composedAgain(stored('theirs'))).toBe(true);
  });
});

describe('what a workspace recalls as it becomes shared', () => {
  it('is everything while one person may use it, asked at each recall', async () => {
    let shared = false;
    const admit = admitWhileShared(
      createSharedMemoryAdmission(async () => ({ known: false }), 'now'),
      () => shared,
    )!;

    expect(await admit(stored('theirs'))).toBe(true);
    shared = true;
    expect(await admit(stored('theirs'))).toBe(false);
  });

  it('is shared when nothing says otherwise', async () => {
    expect(await admitWhileShared(admitOwnMemoryOnly)!(stored('theirs'))).toBe(false);
    expect(admitWhileShared(undefined, () => true)).toBeUndefined();
  });
});
