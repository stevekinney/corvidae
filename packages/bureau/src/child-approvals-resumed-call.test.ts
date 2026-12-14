/**
 * COR-3132 — a tool call resumed after its own tool approval still hands the child approval gate
 * the run that made it.
 *
 * A Codex delegation tool parks for approval like any tool, and Bureau resumes it outside the run's
 * step, where the step's emitter is absent. The gate refuses a request with no parent run, so the
 * resumed call must carry `parentRunId`: it comes from `approvedCallExecutionContext`.
 */
import { MemoryStorage } from '@lostgradient/storage';
import { createAgent, stopWhen, type ChildApprovalOutcome } from '@lostgradient/operative';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createTool, createToolbox } from 'armorer';
import { afterEach, expect, it } from 'bun:test';
import { z } from 'zod';

import type { AgentDefinitions } from './agent-catalog';
import { createBureau } from './create-bureau';

const parkEveryCall = {
  beforeExecute() {
    return {
      allow: false as const,
      status: 'needs_approval' as const,
      reason: 'Operator approval required',
      action: { message: 'Approve the delegation' },
    };
  },
};

const bureaus: Array<{ shutdown: () => Promise<unknown> }> = [];
afterEach(async () => {
  for (const bureau of bureaus.splice(0)) await bureau.shutdown();
});

it('a call resumed after its tool approval carries the parent run, so the gate opens a review of it', async () => {
  const resumed: { parentRunId?: unknown; emitter?: unknown; outcome?: ChildApprovalOutcome } = {};
  const holder: { bureau?: Awaited<ReturnType<typeof createBureau<AgentDefinitions>>> } = {};
  const delegate = createTool({
    name: 'delegate',
    version: '1.0.0',
    description: 'Hands work to a child that asks a person',
    input: z.object({}),
    execute: async (_params, context) => {
      const executionContext = context.executionContext ?? {};
      resumed.parentRunId = executionContext['parentRunId'];
      resumed.emitter = executionContext['childEventEmitter'];
      resumed.outcome = await holder.bureau!.childApprovals.request({
        parentRunId: typeof resumed.parentRunId === 'string' ? resumed.parentRunId : '',
        childRunId: 'codex-1',
        requestId: '1',
        protocol: 'codex',
        action: 'command',
        command: 'bun test',
        prompt: 'Codex asks to run bun test',
        signal: new AbortController().signal,
      });
      return 'done';
    },
  });
  let step = 0;
  const bureau = await createBureau<AgentDefinitions>({
    agents: {
      supervisor: createAgent({
        name: 'supervisor',
        toolbox: createToolbox([delegate], {
          approvalSecret: 'resumed-call-secret',
          policy: parkEveryCall,
        }),
        generate: async () =>
          step++ === 0
            ? { content: '', toolCalls: [{ id: 'call-1', name: 'delegate', arguments: {} }] }
            : { content: 'done', toolCalls: [] },
        stopWhen: stopWhen.toolOutcome('action_required'),
      }),
    },
    storage: new MemoryStorage(),
    durable: false,
  });
  holder.bureau = bureau;
  bureaus.push(bureau);

  const task = await bureau.tasks.start('supervisor', 'delegate the work');
  await task.result();
  const [toolReview] = bureau.reviews.list();
  if (toolReview === undefined || toolReview.kind !== 'tool-approval') {
    throw new Error('expected the delegate call to be parked for approval');
  }
  // Settled, not awaited: the resumed call waits on the child approval it opens.
  void bureau.reviews.resolve({ id: toolReview.id, decision: 'approve', principal: 'operator' });

  await waitUntil(() => bureau.reviews.list().some((review) => review.kind === 'human-wait'), {
    message: 'the resumed call to open its child approval',
  });
  const childReview = bureau.reviews.list().find((review) => review.kind === 'human-wait');
  expect(resumed.parentRunId).toBe(task.id);
  // The step's emitter is absent on a resumed call, which is why the parent run must not depend on it.
  expect(resumed.emitter).toBeUndefined();
  expect(childReview).toMatchObject({
    id: `child-approval:${task.id}:codex-1:1`,
    runId: task.id,
    child: { childRunId: 'codex-1' },
  });

  await bureau.reviews.resolve({
    id: childReview!.id,
    decision: 'approve',
    principal: 'operator',
  });
  await waitUntil(() => resumed.outcome !== undefined, { message: 'the gate to answer' });
  expect(resumed.outcome).toBe('approve');
});
