/**
 * COR-1527 — a workflow file's `schedule` trigger fires through the engine's scheduler. Each
 * Bureau here is maintained by hand, so a fire happens when the test ticks the schedule's next
 * occurrence with `maintain`, and the absence of a fire after a pause, a delete or a file that
 * cannot load is shown by ticking the occurrence a live schedule would have fired at. The
 * scheduler poller's own wall-clock timing is covered in `schedule-fire.slow.test.ts`.
 */
import { afterEach, describe, expect, it } from 'bun:test';

import { AGENT_STEP, workflowFileText } from './testing/workflow-file-fixtures.test-support';
import {
  type AgentCall,
  startWorkflowBureau,
  type WorkflowBureauHarness,
} from './testing/workflow-bureau.test-support';
import { pollUntil } from './schedule-fire-fixtures.test-support';

const harnesses: WorkflowBureauHarness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose();
});

async function waitForReal(condition: () => boolean | Promise<boolean>): Promise<true> {
  await pollUntil(async () => ((await condition()) ? true : undefined), 'the condition');
  return true;
}

const SCHEDULE_ID = 'bureau-workflow-schedule:digest:1';

/** A workflow Bureau whose schedules fire only when the test ticks them. */
async function startManual(
  options: Parameters<typeof startWorkflowBureau>[0] = {},
): Promise<WorkflowBureauHarness> {
  const harness = await startWorkflowBureau({
    ...options,
    overrides: {
      ...options?.overrides,
      maintenance: 'manual',
      durableOwnership: { ownership: 'none' },
    },
  });
  harnesses.push(harness);
  return harness;
}

/** The time the digest schedule fires next, read while it is still live. */
async function nextOccurrence(harness: WorkflowBureauHarness): Promise<number> {
  const schedule = await harness.bureau.schedules.get(SCHEDULE_ID);
  const occurrence = schedule?.nextFireAt;
  if (occurrence === null || occurrence === undefined) {
    throw new Error(`Schedule ${SCHEDULE_ID} has no next occurrence.`);
  }
  return occurrence;
}

/** Ticks the digest schedule's next occurrence, so a live schedule fires once. */
async function tick(harness: WorkflowBureauHarness): Promise<void> {
  await harness.bureau.maintain(await nextOccurrence(harness));
}

/** A writer whose first call waits for `release()`, so an instance can be held mid-step. */
function gatedFirstCall() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let calls = 0;
  return {
    release: open,
    reply: async (_call: AgentCall): Promise<string> => {
      calls += 1;
      if (calls === 1) await gate;
      return 'done';
    },
  };
}

const EVERY_SECOND = { kind: 'schedule', spec: '1s', overlap: 'allow' };

async function instancesOf(harness: WorkflowBureauHarness, workflow: string) {
  const page = await harness.bureau.durableEngine()!.list({ type: workflow });
  return page.items;
}

async function instanceCount(harness: WorkflowBureauHarness, workflow: string): Promise<number> {
  const items = await instancesOf(harness, workflow);
  return items.length;
}

async function scheduleStatus(
  harness: WorkflowBureauHarness,
  id: string,
): Promise<string | undefined> {
  const summary = await harness.bureau.schedules.get(id);
  return summary?.status;
}

async function allCompleted(harness: WorkflowBureauHarness, workflow: string): Promise<boolean> {
  const items = await instancesOf(harness, workflow);
  return items.every((item) => item.status === 'completed');
}

describe('a workflow’s schedule firing', () => {
  it('starts one instance with the fire as its trigger, which the agent step sends as a labelled block', async () => {
    const harness = await startManual({ replies: { writer: () => 'tick answer' } });
    await harness.put(
      'digest.json',
      workflowFileText('digest', {
        trigger: { kind: 'schedule', spec: '1s' },
        steps: [AGENT_STEP],
      }),
    );
    await harness.bureau.workflows?.refresh();
    await tick(harness);

    expect(await waitForReal(() => harness.calls.length >= 1)).toBe(true);
    // Stop further fires before looking, so the count is stable.
    const hash = harness.bureau.workflows!.list()[0]!.hash!;
    await harness.bureau.workflows!.pause('digest', { expectedHash: hash });

    const message = harness.calls[0]!.message;
    expect(message.startsWith('Write the digest\n\nTrigger:\n```json\n')).toBe(true);
    expect(message).toContain('"kind": "schedule"');
    expect(message).toContain('"scheduleId": "bureau-workflow-schedule:digest:1"');
    const instances = await instancesOf(harness, 'digest');
    expect(instances.length).toBeGreaterThanOrEqual(1);
    const first = await harness.bureau.workflows!.getRun(instances.at(-1)!.id);
    expect(first?.trigger).toEqual({
      kind: 'schedule',
      scheduleId: 'bureau-workflow-schedule:digest:1',
    });
  });

  it('starts nothing new once the workflow is paused, while an instance already running completes', async () => {
    const gated = gatedFirstCall();
    const harness = await startManual({ replies: { writer: gated.reply } });
    await harness.put(
      'digest.json',
      workflowFileText('digest', { trigger: EVERY_SECOND, steps: [AGENT_STEP] }),
    );
    await harness.bureau.workflows?.refresh();
    await tick(harness);
    // The first fire is held in the agent step.
    expect(await waitForReal(() => harness.calls.length >= 1)).toBe(true);
    const due = await nextOccurrence(harness);

    const hash = harness.bureau.workflows!.list()[0]!.hash!;
    await harness.bureau.workflows!.pause('digest', { expectedHash: hash });
    const before = await instanceCount(harness, 'digest');

    // The occurrence a live schedule would fire at, with `overlap: 'allow'`, starts nothing.
    await harness.bureau.maintain(due);
    expect(await instanceCount(harness, 'digest')).toBe(before);

    gated.release();
    expect(
      await waitForReal(async () => {
        const items = await instancesOf(harness, 'digest');
        return items.length === before && items.every((item) => item.status === 'completed');
      }),
    ).toBe(true);
  });

  it('starts nothing once the file is deleted, cancels the schedule, and lets a running instance complete', async () => {
    const gated = gatedFirstCall();
    const harness = await startManual({ replies: { writer: gated.reply } });
    await harness.put(
      'digest.json',
      workflowFileText('digest', { trigger: EVERY_SECOND, steps: [AGENT_STEP] }),
    );
    await harness.bureau.workflows?.refresh();
    await tick(harness);
    expect(await waitForReal(() => harness.calls.length >= 1)).toBe(true);
    const due = await nextOccurrence(harness);

    const hash = harness.bureau.workflows!.list()[0]!.hash!;
    await harness.bureau.workflows!.delete('digest', { expectedHash: hash });
    expect(await scheduleStatus(harness, SCHEDULE_ID)).toBe('cancelled');
    const before = await instanceCount(harness, 'digest');

    await harness.bureau.maintain(due);
    expect(await instanceCount(harness, 'digest')).toBe(before);

    gated.release();
    expect(await waitForReal(() => allCompleted(harness, 'digest'))).toBe(true);
  });

  it('starts nothing while the file can’t load, under the schedule its last good version made, and fires again once it parses (COR-2009)', async () => {
    const harness = await startManual({ replies: { writer: () => 'done' } });
    const good = workflowFileText('digest', { trigger: EVERY_SECOND, steps: [AGENT_STEP] });
    await harness.put('digest.json', good);
    await harness.bureau.workflows?.refresh();
    await tick(harness);
    expect(await waitForReal(() => harness.calls.length >= 1)).toBe(true);
    const due = await nextOccurrence(harness);

    await harness.put('digest.json', '{');
    await harness.bureau.workflows?.refresh();
    expect(await waitForReal(() => allCompleted(harness, 'digest'))).toBe(true);
    const before = await instanceCount(harness, 'digest');

    // The occurrence a schedule that still started runs would fire at starts nothing.
    await harness.bureau.maintain(due);
    expect(await instanceCount(harness, 'digest')).toBe(before);
    expect(await scheduleStatus(harness, SCHEDULE_ID)).toBe('paused');

    await harness.put('digest.json', good);
    await harness.bureau.workflows?.refresh();
    expect(await scheduleStatus(harness, SCHEDULE_ID)).toBe('active');
    // Tick each occurrence the schedule reports, as the poller would, until one starts an instance.
    // Right after it is reactivated, the summary names the occurrence that already fired as
    // `nextFireAt`, and the first tick only moves it on; the poller absorbs that in one extra tick.
    for (let ticks = 0; ticks < 3 && (await instanceCount(harness, 'digest')) === before; ticks++) {
      await tick(harness);
    }
    expect(await waitForReal(async () => (await instanceCount(harness, 'digest')) > before)).toBe(
      true,
    );
  });
});
