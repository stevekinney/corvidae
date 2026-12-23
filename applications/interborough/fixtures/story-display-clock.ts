import type { RuntimeClock } from '@lostgradient/operative';

import type { OffsetRuntime } from '~/src/host/offset-runtime.ts';

/**
 * The story's time without the real time that passed: it moves when the story moves its clock and at
 * no other time. While the story's real clock stands still it reads what `runtime` does, and once the
 * seed is done and a capture lets that clock run, it stays where the story ended, so what a chat
 * stamps from then on is the same on every boot while the host's leases and timers run on (COR-3319).
 * It reads no real clock, so no reading can fall a millisecond short of a minute.
 */
export function storyDisplayClock(runtime: Pick<OffsetRuntime, 'lastSet'>): RuntimeClock {
  return { now: runtime.lastSet, nowISO: () => new Date(runtime.lastSet()).toISOString() };
}
