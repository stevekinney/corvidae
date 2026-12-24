/**
 * COR-3319 — two boots of the direct Codex chat host in a capture read the same: the folder its
 * working directory is in, and every time its chat shows, those a restart restores included. Its
 * clock for leases and timers is the real one either way.
 *
 * Each host starts a process, so the two boots run while this file loads and the tests read what they
 * recorded.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';
import { startCodexChatHost } from '~/tests/e2e/codex-chat-host.ts';

import {
  chatReads,
  decide,
  instantsOf,
  pendingReview,
  sendMessage,
} from './e2e-chat-host-times.test-support.ts';

/** A build directory with no build in it: these tests read the host's API and none of its pages. */
const NO_BUILD = join(tmpdir(), 'interborough-no-build');
const CAPTURE = 'INTERBOROUGH_DESIGN_REVIEW_CAPTURE';

type Instants = readonly [path: string, instant: number][];

/** Every instant is the sample "now", within the second that keeps one chat after another. */
function expectHeld(instants: Instants): void {
  expect(instants.length).toBeGreaterThan(0);
  for (const [path, instant] of instants) {
    const late = instant - SAMPLE_NOW_MILLISECONDS;
    expect([path, late >= 0 && late < 1_000]).toEqual([path, true]);
  }
}

/** One boot: a turn that asks, is denied and answers, and every time a page of it reads. */
async function boot(): Promise<{ workspace: string; instants: Instants }> {
  const host = await startCodexChatHost(NO_BUILD);
  try {
    const turn = sendMessage(host, 'codex-chat-proof', 'chat', 'approve-command');
    const review = await pendingReview(host, 'chat');
    const waiting = instantsOf(await chatReads(host, 'chat'), 'waiting');
    await decide(host, review.id, 'deny');
    const events = instantsOf(await turn, 'event');
    const settled = instantsOf(await chatReads(host, 'chat'), 'settled');
    return { workspace: host.workspace, instants: [...waiting, ...events, ...settled] };
  } finally {
    await host.close();
  }
}

/** One host restarted with an approval waiting in one chat and a turn running in another. */
async function restart() {
  const host = await startCodexChatHost(NO_BUILD, true);
  // The restart ends each stream; what the run asked or wrote is read from the next process.
  const start = (thread: string, content: string) =>
    sendMessage(host, 'codex-chat-proof', thread, content).catch(() => []);
  try {
    const approval = start('chat', 'approve-command');
    const asked = await pendingReview(host, 'chat');
    const interrupted = start('interrupted', 'hold');
    await waitUntil(async () => instantsOf(await chatReads(host, 'interrupted')).length > 0, {
      message: 'the interrupted chat to be stored',
    });
    await host.restart();
    await Promise.all([approval, interrupted]);
    return {
      asked,
      restored: await pendingReview(host, 'chat'),
      restoredChat: instantsOf(await chatReads(host, 'chat'), 'restored'),
      interruptedChat: instantsOf(await chatReads(host, 'interrupted'), 'interrupted'),
    };
  } finally {
    await host.close();
  }
}

/** Runs `body` as a capture does: only whether the folder is set matters to the host. */
async function captured<T>(body: () => Promise<T>): Promise<T> {
  const previous = process.env[CAPTURE];
  process.env[CAPTURE] = 'capture';
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env[CAPTURE];
    else process.env[CAPTURE] = previous;
  }
}

const first = await captured(boot);
const second = await captured(boot);

test('two boots in a capture name the same folder', () => {
  expect(second.workspace).toBe(first.workspace);
});

test('two boots in a capture show the same first time, and the same times after it', () => {
  expect(first.instants.length).toBeGreaterThan(5);
  expect(second.instants[0]).toEqual(first.instants[0]);
  const times = (instants: Instants) =>
    [...new Set(instants.map(([path, instant]) => `${path} ${String(instant)}`))].toSorted();
  expect(times(second.instants)).toEqual(times(first.instants));
  expectHeld(first.instants);
});

test('a restart leaves every time held: an approval it restores and a turn it interrupts', async () => {
  // The restart runs here, so that a wait it gives up on fails this test.
  const restarted = await captured(restart);
  expect(restarted.asked.requestedAt).toBe(SAMPLE_NOW_MILLISECONDS);
  expect(restarted.restored.id).toBe(restarted.asked.id);
  expect(restarted.restored.requestedAt).toBe(SAMPLE_NOW_MILLISECONDS);
  expectHeld(restarted.restoredChat);
  expectHeld(restarted.interruptedChat);
});
