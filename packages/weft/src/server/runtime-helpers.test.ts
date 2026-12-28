import { describe, expect, it } from 'bun:test';

import { claimNextSequence, evictOldestAffinityEntries } from './runtime-helpers.ts';

describe('claimNextSequence', () => {
  it('returns the current sequence and increments it for the next event', () => {
    const sequenceCounters = new Map([['wf-1', 4]]);

    expect(claimNextSequence(sequenceCounters, 'wf-1')).toBe(4);
    expect(sequenceCounters.get('wf-1')).toBe(5);
  });

  it('throws when the sequence counter has not been initialized', () => {
    expect(() => claimNextSequence(new Map(), 'wf-missing')).toThrow(
      'Sequence counter for workflow "wf-missing" accessed before initialization',
    );
  });
});

describe('evictOldestAffinityEntries', () => {
  it('keeps the cache unchanged while it is within the configured cap', () => {
    const workerAffinity = new Map([
      ['wf-1', 'worker-1'],
      ['wf-2', 'worker-2'],
    ]);

    evictOldestAffinityEntries(workerAffinity, 2);

    expect([...workerAffinity.entries()]).toEqual([
      ['wf-1', 'worker-1'],
      ['wf-2', 'worker-2'],
    ]);
  });

  it('evicts the oldest affinity entry when the cache exceeds the cap', () => {
    const workerAffinity = new Map([
      ['wf-1', 'worker-1'],
      ['wf-2', 'worker-2'],
      ['wf-3', 'worker-3'],
    ]);

    evictOldestAffinityEntries(workerAffinity, 2);

    expect([...workerAffinity.entries()]).toEqual([
      ['wf-2', 'worker-2'],
      ['wf-3', 'worker-3'],
    ]);
  });
});
