/**
 * COR-3319 — the end-to-end host's own chats on a capture's display clock: the demo plugin's refund
 * approval and a Codex delegation, each of which signs or stamps with a clock of its own that the
 * harness has to hand it.
 */
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import { captureDisplayClock } from '~/tests/e2e/capture-host-clock.ts';
import {
  CAPTURE_CHILD_MILLISECONDS,
  CODEX_DELEGATION_AGENT,
  codexDelegationAgent,
} from '~/tests/e2e/codex-delegation-agent.ts';

import { bindHome, enableDemoPlugin } from './demo-plugin-home.ts';
import {
  chatReads,
  decide,
  instantsOf,
  pendingReview,
  sendMessage,
} from './e2e-chat-host-times.test-support.ts';
import { startHost, type Host } from './host.ts';

/** The lifetime Armorer gives an approval whose toolbox names none. */
const DEFAULT_TIME_TO_LIVE = 5 * 60_000;

/**
 * Every instant is the sample "now", within the second that keeps one chat after another, or up to
 * `moved` later for a chat whose agent moves the clock on.
 */
function expectHeld(instants: readonly [path: string, instant: number][], moved = 0): void {
  expect(instants.length).toBeGreaterThan(0);
  for (const [path, instant] of instants) {
    const from = path.endsWith('expiresAt')
      ? SAMPLE_NOW_MILLISECONDS + DEFAULT_TIME_TO_LIVE
      : SAMPLE_NOW_MILLISECONDS;
    expect([path, instant >= from && instant < from + moved + 1_000]).toEqual([path, true]);
  }
}

test('a refund approval and a delegation to Codex show only the held time', async () => {
  const root = await mkdtemp(join(tmpdir(), 'capture-display-clock-'));
  const home = join(root, 'home');
  let host: Host | undefined;
  try {
    await bindHome(home);
    await enableDemoPlugin(home);
    const displayClock = captureDisplayClock(true)!;
    const started: Host = await startHost({
      displayClock,
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      extraAgents: {
        agents: {
          [CODEX_DELEGATION_AGENT]: codexDelegationAgent(
            () => started.bureau,
            root,
            displayClock,
          ),
        },
      },
    });
    host = started;
    await started.bureau.plugins.ready();

    const refund = instantsOf(
      await sendMessage(started, 'demo:tool-runner', 'refund', 'Refund order-1001'),
      'refund event',
    );
    await pendingReview(started, 'refund');
    const waiting = instantsOf(await chatReads(started, 'refund'), 'refund');
    expect(waiting.some(([path]) => path.endsWith('expiresAt'))).toBe(true);
    expectHeld([...refund, ...waiting]);

    const turn = sendMessage(started, CODEX_DELEGATION_AGENT, 'delegation', 'Review the notes.');
    const command = await pendingReview(started, 'delegation');
    const asked = instantsOf(await chatReads(started, 'delegation'), 'delegation asked');
    await decide(started, command.id, 'deny');
    const file = await pendingReview(started, 'delegation', command.id);
    await decide(started, file.id, 'deny');
    const events = instantsOf(await turn, 'delegation event');
    // The card's own length is the child's recorded start to the stream's last word of it.
    expect(events.some(([path]) => path.endsWith('startedAt'))).toBe(true);
    const finished = instantsOf(await chatReads(started, 'delegation'), 'delegation');
    expectHeld(asked);
    expectHeld([...events, ...finished], CAPTURE_CHILD_MILLISECONDS);
    // The step took what the child moved the clock by, so it shows that duration in every capture.
    const timing = (end: string): number | undefined =>
      finished.find(([path]) => path.endsWith(`toolTiming.${end}`))?.[1];
    expect(timing('endedAt')! - timing('startedAt')!).toBe(CAPTURE_CHILD_MILLISECONDS);
  } finally {
    await host?.close();
    await rm(root, { recursive: true, force: true });
  }
});
