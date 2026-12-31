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
  chargesThenReports,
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
  movableRuntime,
  person,
  stoppingStore,
} from '../testing/expired-reviews.test-support.ts';
import { launchesTheRun, LOSSES, openLosingSqlite } from '../testing/lost-store.test-support.ts';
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

  it('is told once, and no other end before it, when its host stops while it starts the next run', async () => {
    const store = stoppingStore();
    const agent = (charges: number[]) => ({
      toolbox: askingToolbox(chargeTool(charges), createDefaultRuntimeServices()),
      stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
    });
    const [charged, chargedAgain]: number[][] = [[], []];
    const first = await openPushBureau(chargesThenReports(), {
      bureauStorage: store.storage,
      agent: agent(charged!),
      bureauOptions: { approvalAuthority: dayForKeyRuns },
    });
    cleanups.push(() => first.dispose());
    first.startDelivery();
    const sent = await call(first, 'SendMessage', {
      message: message('Charge it'),
      configuration: { returnImmediately: true, taskPushNotificationConfig: webhook(first) },
    });
    const { id } = sent.result.task;
    const review = await approvalOf(first.opened.bureau, id);
    const stopped = store.leaveAfter(
      (written) =>
        written.includes('bureau-task:v1:') &&
        written.includes(`"a2aTask":"${id}"`) &&
        !written.includes(`"taskId":"${id}"`),
    );
    await decide(first.opened.bureau, review.id, person);
    await stopped;
    first.stopDelivery();

    // The next host is held as it takes the run off, so what it told before that has been sent.
    const next = stoppingStore(store.shared);
    const withdrawal = next.hold(
      (written) => written.includes('taskContinuations') && written.includes('"state":"owed"'),
    );
    const runtime = movableRuntime();
    runtime.moveTo(60_000);
    const second = await openPushBureau(chargesThenReports(), {
      after: first,
      bureauStorage: next.storage,
      agent: agent(chargedAgain!),
      bureauOptions: { approvalAuthority: dayForKeyRuns, runtime },
    });
    cleanups.push(() => second.dispose());
    second.startDelivery();
    cleanups.push(() => withdrawal.open());
    await withdrawal.reached;
    await quietFor(200);
    expect(pushedEnds(second)).toEqual([]);

    withdrawal.open();
    await waitUntil(() => pushedEnds(second).length > 0, { message: 'the end to be pushed' });
    await quietFor(200);
    expect(pushedEnds(second)).toEqual([COMPLETED]);
    expect([charged, chargedAgain]).toEqual([[4242], []]);
  });

  it.each([
    ['refused', COMPLETED, 'It ended as success.'],
    ['landed', FAILED, 'The tool ran once and its result is saved'],
  ] as const)(
    'is told once, in plain words, when the launch of its next run is %s and unheard',
    async (how, end, text) => {
      const store = openLosingSqlite();
      const fixture = await openPushBureau(chargesThenReports(), {
        bureauStorage: store.storage,
        agent: {
          toolbox: askingToolbox(chargeTool([]), createDefaultRuntimeServices()),
          stopWhen: stopWhen.some(stopWhen.pendingApproval(), stopWhen.noToolCalls()),
        },
        bureauOptions: { approvalAuthority: dayForKeyRuns, onDiagnostic: () => undefined },
      });
      cleanups.push(() => fixture.dispose());
      fixture.startDelivery();
      const sent = await call(fixture, 'SendMessage', {
        message: message('Charge it'),
        configuration: { returnImmediately: true, taskPushNotificationConfig: webhook(fixture) },
      });
      const { id } = sent.result.task;
      const review = await approvalOf(fixture.opened.bureau, id);
      store.lose(how, launchesTheRun);
      await decide(fixture.opened.bureau, review.id, person);

      await waitUntil(() => pushedEnds(fixture).length > 0, { message: 'the end to be pushed' });
      await quietFor(200);
      expect(pushedEnds(fixture)).toEqual([end]);
      const read = await call(fixture, 'GetTask', { id });
      expect(read.result.status.message.parts[0].text).toContain(text);
      const told = JSON.stringify(fixture.receiver.requests.map(({ body }) => body));
      expect(told).not.toContain('could not be reached');
      expect(store.lost).toEqual([how]);
    },
  );

  it.each([...LOSSES])(
    'is told once, in plain words, when the launch of a first message is %s and unheard',
    async (how) => {
      const store = openLosingSqlite();
      const fixture = await openPushBureau(chargesThenReports(), {
        bureauStorage: store.storage,
        bureauOptions: { onDiagnostic: () => undefined },
      });
      cleanups.push(() => fixture.dispose());
      fixture.startDelivery();
      store.lose(how, launchesTheRun);
      await call(fixture, 'SendMessage', {
        message: message('Hello'),
        configuration: { returnImmediately: true, taskPushNotificationConfig: webhook(fixture) },
      });
      await waitUntil(() => pushedEnds(fixture).length > 0, { message: 'the end to be pushed' });
      await quietFor(200);
      expect(pushedEnds(fixture)).toEqual([FAILED]);
      const told = JSON.stringify(fixture.receiver.requests.map(({ body }) => body));
      expect(told).not.toContain('could not be reached');
      expect(told).toContain('The agent did not start.');
    },
  );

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
