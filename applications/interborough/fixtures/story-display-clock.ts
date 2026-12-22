import type { RuntimeClock } from '@lostgradient/operative';

import type { OffsetRuntime } from '~/src/host/offset-runtime.ts';

/**
 * The story's time without the real time that passed: it moves when the story moves its clock and at
 * no other time. While `realNow` stands still it reads what `runtime` does, and once the seed is done
 * and a capture lets `realNow` run, it stays where the story ended, so what a chat stamps from then
 * on is the same on every boot while the host's leases and timers run on (COR-3319).
 */
export function storyDisplayClock(
  runtime: Pick<OffsetRuntime, 'clock'>,
  realNow: () => number,
): RuntimeClock {
  const startedAt = realNow();
  const now = (): number => runtime.clock.now() - (realNow() - startedAt);
  return { now, nowISO: () => new Date(now()).toISOString() };
}
