/**
 * How a task that goes on after an approval ends, for whoever follows it: a webhook, a stream and
 * `GetTask` are told the same end, and each is told once, whether the next run was still owed, was
 * starting, or was going.
 */
import { createDefaultRuntimeServices } from '@lostgradient/lifecycle';
import { type GenerateFunction, stopWhen } from '@lostgradient/operative';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import {
  approvalOf,
  askingToolbox,
  CANCELED,
  charge,
  chargeTool,
  cleanUp,
  cleanups,
  COMPLETED,
  dayForKeyRuns,
  decide,
  FAILED,
  gate,
  HOUR,
  type Json,
  message,
  person,
  stoppingStore,
} from '../testing/expired-reviews.test-support.ts';
import { call, openPushBureau, type PushFixture, rpc, webhook } from './a2a-push.test-support.ts';

afterEach(cleanUp);

const TERMINAL: readonly string[] = [COMPLETED, FAILED, CANCELED];

/** Every terminal state the webhook received, in order. */
const pushedEnds = (fixture: PushFixture): string[] =>
  fixture.receiver.requests
    .map(({ body }) => (body.statusUpdate ?? body.task)?.status?.state)
    .filter((state) => TERMINAL.includes(state));

/** Reads a whole subscription, which closes with the task's end, and answers its states. */
async function streamedStates(fixture: PushFixture, id: string): Promise<string[]> {
  const response = await fixture.opened.handler(rpc('SubscribeToTask', { id }));
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice('data:'.length)).result)
    .map((result: Json) => (result.statusUpdate ?? result.task)?.status?.state)
    .filter((state) => state !== undefined);
}

type Phase = 'owed' | 'starting' | 'running';
type End = 'completed' | 'failed' | 'canceled';

/**
 * A task whose agent goes on after its approval, held in one phase of that until it is let go.
 * `whileCharging` runs inside the approved call, and is given the cancellation of the task.
 */
async function taskIn(
  phase: Phase,
  end: End,
  whileCharging: (cancel: () => Promise<Json>) => Promise<void> = async () => undefined,
) {
  const store = stoppingStore();
  let cancel: () => Promise<Json> = async () => undefined;
  const turn = gate();
  let calls = 0;
  const generate: GenerateFunction = async () => {
    calls += 1;
    if (calls === 1) return { content: 'Asking first.', toolCalls: [charge] };
    if (phase === 'running' || end === 'canceled') await turn.opened;
    if (end === 'failed') throw new Error('The model is gone.');
    return { content: 'All done.', toolCalls: [] };
  };
  const limited = phase === 'owed' && end === 'canceled';
  const fixture = await openPushBureau(generate, {
    bureauStorage: store.storage,
    agent: {
      toolbox: askingToolbox(
        chargeTool([], false, () => whileCharging(() => cancel())),
        createDefaultRuntimeServices(),
      ),
      stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
    },
    bureauOptions: {
      approvalAuthority: dayForKeyRuns,
      ...(limited
        ? { flowControl: { rateLimit: { limit: 1, windowMilliseconds: HOUR, key: () => 'all' } } }
        : {}),
    },
  });
  cleanups.push(() => fixture.dispose());
  fixture.startDelivery();
  const sent = await call(fixture, 'SendMessage', {
    message: message('Charge it'),
    configuration: { returnImmediately: true, taskPushNotificationConfig: webhook(fixture) },
  });
  const { id } = sent.result.task;
  cancel = () => call(fixture, 'CancelTask', { id });
  const review = await approvalOf(fixture.opened.bureau, id);
  const streamed = streamedStates(fixture, id);
  const saysState = (state: string) => (written: string) => written.includes(`"state":"${state}"`);
  if (phase === 'owed' && end === 'failed') store.refuse(saysState('starting'));
  const held = phase === 'starting' ? store.hold(saysState('started')) : undefined;
  // A decision whose task is canceled meanwhile may be answered with that.
  await decide(fixture.opened.bureau, review.id, person).catch(() => undefined);
  await held?.reached;
  if (phase === 'running') await waitUntil(() => calls === 2, { message: 'the next run' });
  return { fixture, id, streamed, turn, held };
}

const CELLS: ReadonlyArray<readonly [End, Phase, string]> = [
  ['canceled', 'owed', CANCELED],
  ['canceled', 'starting', CANCELED],
  ['canceled', 'running', CANCELED],
  ['failed', 'owed', FAILED],
  ['failed', 'starting', FAILED],
  ['failed', 'running', FAILED],
  ['completed', 'starting', COMPLETED],
  ['completed', 'running', COMPLETED],
];

describe('the end of a task that goes on after its approval', () => {
  for (const [end, phase, state] of CELLS) {
    it(`is told once when it is ${end} while its next run is ${phase}`, async () => {
      const { fixture, id, streamed, turn, held } = await taskIn(phase, end);
      const canceling = end === 'canceled' ? call(fixture, 'CancelTask', { id }) : undefined;
      if (held !== undefined) {
        await quietFor(50);
        held.open();
      }
      const canceled = await canceling;
      turn.open();

      if (end === 'canceled') expect(canceled.result.status.state).toBe(CANCELED);
      await waitUntil(() => pushedEnds(fixture).length > 0, { message: 'the end to be pushed' });
      const states = await streamed;
      await quietFor(200);
      expect(pushedEnds(fixture)).toEqual([state]);
      expect(states.filter((seen) => TERMINAL.includes(seen))).toEqual([state]);
      const read = await call(fixture, 'GetTask', { id });
      expect(read.result.status.state).toBe(state);
    });
  }

  it('is told once when it is canceled while the approved call runs', async () => {
    let canceled: Json;
    // The decision's own event reaches the history with the cancellation already recorded.
    const { fixture, id, streamed } = await taskIn('owed', 'canceled', async (cancel) => {
      canceled = await cancel();
    });
    expect(canceled.result.status.state).toBe(CANCELED);
    await waitUntil(() => pushedEnds(fixture).length > 0, { message: 'the end to be pushed' });
    const states = await streamed;
    await quietFor(200);
    expect(pushedEnds(fixture)).toEqual([CANCELED]);
    expect(states.filter((seen) => TERMINAL.includes(seen))).toEqual([CANCELED]);
    const read = await call(fixture, 'GetTask', { id });
    expect(read.result.status.state).toBe(CANCELED);
  });

  it('is not told to a webhook that is added after it', async () => {
    const { fixture, id, streamed } = await taskIn('owed', 'canceled');
    await call(fixture, 'CancelTask', { id });
    await streamed;
    await waitUntil(() => pushedEnds(fixture).length > 0, { message: 'the end to be pushed' });
    const added = await call(fixture, 'CreateTaskPushNotificationConfig', {
      taskId: id,
      ...webhook(fixture, { url: fixture.receiver.url('/later') }),
    });
    expect(added.error).toBeUndefined();
    await quietFor(200);
    expect(pushedEnds(fixture)).toEqual([CANCELED]);
  });
});
