/**
 * What an agent does on an A2A task once the approval it waited on is answered or expires: it goes
 * on, once, in the same context, and the caller follows one task from start to end.
 */
import type { GenerateFunction } from '@lostgradient/operative';
import { describe, expect, it } from 'bun:test';

import { decide, person } from '../testing/expired-reviews.test-support.ts';
import {
  charge,
  COMPLETED,
  expectNoCall,
  heldTask,
  type Json,
  openServed,
  taskIn,
} from './a2a-approval.test-support.ts';

/** What the agent was shown of its latest tool call, each time it was asked to go on. */
type Seen = Array<{ readonly outcome: string | undefined; readonly content: unknown }>;

/** Asks to charge, then says what came of it. Each later turn keeps what the agent was shown. */
function chargesThenReports(seen: Seen = []): GenerateFunction {
  return async ({ conversation }) => {
    const result = conversation.getMessages().at(-1)?.toolResult;
    if (result === undefined) return { content: 'Asking first.', toolCalls: [charge] };
    seen.push({ outcome: result.outcome, content: result.content });
    return { content: `It ended as ${result.outcome}.`, toolCalls: [] };
  };
}

const textOf = (task: Json): string => task.status.message?.parts?.[0]?.text;

describe('a task whose approval is answered', () => {
  it('goes on with the tool’s result, and ends with the agent’s answer', async () => {
    const seen: Seen = [];
    const served = await openServed({ generate: chargesThenReports(seen) });
    const { id, review } = await heldTask(served);

    await decide(served.bureau, review, person);
    const task = await taskIn(served, id, COMPLETED);

    expect(textOf(task)).toBe('It ended as success.');
    expect(task.artifacts[0].parts[0].text).toBe('It ended as success.');
    expect(seen).toEqual([{ outcome: 'success', content: { charged: 4242 } }]);
    expect(served.world.charges).toEqual([4242]);
    expectNoCall(task);
  });
});
