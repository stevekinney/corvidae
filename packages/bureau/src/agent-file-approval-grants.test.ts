/**
 * COR-1828 — approving with `remember` allows the tool for the rest of the chat, and only the chat:
 * the next `on-changes` ask for that tool in that chat is skipped; another chat still asks, a tool set
 * to `always` still asks, a tool set to `blocked` is still denied, a fork starts with none, and a
 * deleted chat takes its grants along.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EventType } from '@ag-ui/core';
import { MemoryStorage } from '@lostgradient/storage';
import { createTool } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { BureauError } from './bureau-errors';
import {
  aliceHandlerOver,
  cancelRequest,
  runAgentInput,
  startRequest,
} from './http/ag-ui-fixtures.test-support';
import { readAgUiStream } from './http/ag-ui-stream.test-support';
import { buildBureauHandlerHost, createBureauHandler } from './http/create-bureau-handler';
import { RESOLVED_REVIEW_KEY_PREFIX } from './resolved-review-record';
import { agentFileDirectory } from './sources/agent-file-directory';
import { type FileBureauHarness, startFileBureau } from './testing/agent-file-bureau.test-support';
import { waitForTaskState } from './test';
import { agentFileText, KNOWN_MODEL } from './testing/agent-file-fixtures.test-support';
import type { Bureau } from './bureau-types/facade';
import type { BureauDiagnostic } from './bureau-types/options';

const executed: string[] = [];

const issueRefund = createTool({
  name: 'issue-refund',
  version: '1.0.0',
  description: 'Refund an order',
  input: z.object({ orderId: z.string() }),
  metadata: { mutates: true, summary: 'Refund order {orderId}' },
  execute: async ({ orderId }) => {
    executed.push(`issue-refund:${orderId}`);
    return { refunded: orderId };
  },
});

const sendReceipt = createTool({
  name: 'send-receipt',
  version: '1.0.0',
  description: 'Send a receipt',
  input: z.object({ orderId: z.string() }),
  metadata: { mutates: true },
  execute: async ({ orderId }) => {
    executed.push(`send-receipt:${orderId}`);
    return { sent: orderId };
  },
});

/** A plugin's refund tool, which a provider calls `shop__issue-refund` and a grant names by its id. */
const shopRefund = createTool({
  name: 'issue-refund',
  version: '1.0.0',
  description: 'Refund an order from the shop',
  input: z.object({ orderId: z.string() }),
  metadata: { mutates: true },
  execute: async ({ orderId }) => {
    executed.push(`shop:issue-refund:${orderId}`);
    return { refunded: orderId };
  },
});

const TOOLS = {
  'issue-refund': issueRefund,
  'send-receipt': sendReceipt,
  'shop:issue-refund': shopRefund,
};
const ALICE = 'api-key:alice';
const BOB = 'api-key:bob';

const roots: string[] = [];
const harnesses: FileBureauHarness[] = [];

/** The calls the model has asked for, by `tool:orderId`: it asks for each once. */
const asked = new Set<string>();
/**
 * A call after whose answer the model's next step fails, by `tool:orderId`, once: a reply that
 * stops after the tool may have run.
 */
const failing = { after: undefined as string | undefined };

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  executed.length = 0;
  asked.clear();
  failing.after = undefined;
});

/** What the model asks for on its first step of a run; read when the step runs. */
const plan: { tool: string; orderId: string } = { tool: 'issue-refund', orderId: 'A1' };

async function start(
  approvals?: string,
  storage?: MemoryStorage,
  tools = '[issue-refund, send-receipt]',
  onDiagnostic?: (diagnostic: BureauDiagnostic) => void,
): Promise<FileBureauHarness> {
  const directory = await mkdtemp(join(tmpdir(), 'bureau-approval-grants-'));
  roots.push(directory);
  const harness = await startFileBureau({
    directory,
    scripts: {
      [KNOWN_MODEL.split('/')[1] as string]: () => {
        // A run asks once for an order. Its second step, after the result or the refusal, answers.
        const key = `${plan.tool}:${plan.orderId}`;
        if (asked.has(key) && failing.after === key) {
          failing.after = undefined;
          throw new Error('The model provider dropped the connection.');
        }
        if (asked.has(key)) return 'Done.';
        asked.add(key);
        return {
          content: '',
          toolCalls: [{ name: plan.tool, arguments: { orderId: plan.orderId } }],
        };
      },
    },
    overrides: {
      id: 'grants-bureau',
      agentApprovalSecret: 'grants-secret',
      ...(storage === undefined ? {} : { storage }),
      ...(onDiagnostic === undefined ? {} : { onDiagnostic }),
      agentSource: agentFileDirectory(directory, { tools: TOOLS }),
    },
  });
  harnesses.push(harness);
  await harness.put(
    'helper.md',
    agentFileText({
      model: KNOWN_MODEL,
      tools,
      ...(approvals === undefined ? {} : { approvals }),
    }),
  );
  await harness.bureau.agents.refresh();
  return harness;
}

function pendingOf(bureau: Bureau, runId: string) {
  return bureau.reviews.list().filter((review) => review.runId === runId);
}

/** Asks for `tool` on `orderId` in a chat (a new one unless `contextId` names it) and returns the run and its chat. */
async function ask(
  bureau: Bureau,
  tool: string,
  orderId: string,
  contextId?: string,
): Promise<{ id: string; contextId: string }> {
  plan.tool = tool;
  plan.orderId = orderId;
  const task = await bureau.tasks.start('helper', 'Go.', {
    principal: ALICE,
    ...(contextId === undefined ? {} : { contextId }),
  });
  await task.result();
  return { id: task.id, contextId: task.contextId };
}

/** Approves the one tool approval a run holds, asking to remember its tool. */
async function approveRemembering(bureau: Bureau, runId: string, remember = true) {
  const [review] = pendingOf(bureau, runId);
  if (review?.kind !== 'tool-approval') throw new Error('Expected a tool approval.');
  return bureau.reviews.resolve({
    id: review.id,
    decision: 'approve',
    principal: BOB,
    ...(remember ? { remember: true } : {}),
  });
}

describe('approving with remember (COR-1828)', () => {
  it('skips the next on-changes ask for the tool in the same chat, and not in another chat', async () => {
    const { bureau } = await start();
    const first = await ask(bureau, 'issue-refund', 'A1');
    expect(await bureau.reviews.mayRemember(pendingOf(bureau, first.id)[0]!)).toBe(true);
    expect(
      await buildBureauHandlerHost(bureau, []).reviews.mayRemember?.(
        pendingOf(bureau, first.id)[0]!,
      ),
    ).toBe(true);
    const resolved = await approveRemembering(bureau, first.id);
    expect(resolved).toMatchObject({ decision: 'approve', remembered: true, loosened: true });
    expect(executed).toEqual(['issue-refund:A1']);

    // The same chat: the same tool runs without asking.
    const again = await ask(bureau, 'issue-refund', 'A2', first.contextId);
    expect(pendingOf(bureau, again.id)).toHaveLength(0);
    expect(executed).toEqual(['issue-refund:A1', 'issue-refund:A2']);

    // Another chat has no grant, and asks.
    const elsewhere = await ask(bureau, 'issue-refund', 'A3');
    expect(pendingOf(bureau, elsewhere.id)).toHaveLength(1);
    expect(executed).toEqual(['issue-refund:A1', 'issue-refund:A2']);
  });

  it('allows only the tool that was approved', async () => {
    const { bureau } = await start();
    const first = await ask(bureau, 'issue-refund', 'A1');
    await approveRemembering(bureau, first.id);

    const other = await ask(bureau, 'send-receipt', 'A1', first.contextId);

    expect(pendingOf(bureau, other.id)).toHaveLength(1);
    expect(executed).toEqual(['issue-refund:A1']);
  });

  it('grants nothing when the approval does not ask to remember', async () => {
    const { bureau } = await start();
    const first = await ask(bureau, 'issue-refund', 'A1');
    const resolved = await approveRemembering(bureau, first.id, false);
    expect(resolved.remembered).toBeUndefined();
    expect(resolved.loosened).toBeUndefined();

    const again = await ask(bureau, 'issue-refund', 'A2', first.contextId);

    expect(pendingOf(bureau, again.id)).toHaveLength(1);
  });

  it('keeps a tool set to always asking after it was remembered', async () => {
    const { bureau } = await start('{ issue-refund: always }');
    const first = await ask(bureau, 'issue-refund', 'A1');
    expect(await bureau.reviews.mayRemember(pendingOf(bureau, first.id)[0]!)).toBe(false);
    const resolved = await approveRemembering(bureau, first.id);
    expect(resolved).toMatchObject({ remembered: true, loosened: false });

    const again = await ask(bureau, 'issue-refund', 'A2', first.contextId);

    expect(pendingOf(bureau, again.id)).toHaveLength(1);
    expect(executed).toEqual(['issue-refund:A1']);
  });

  it('keeps a tool that is blocked denied after it was remembered', async () => {
    const harness = await start();
    const { bureau } = harness;
    const first = await ask(bureau, 'issue-refund', 'A1');
    await approveRemembering(bureau, first.id);
    // The file changes: the tool is blocked from now on, grant or no grant.
    await harness.put(
      'helper.md',
      agentFileText({
        model: KNOWN_MODEL,
        tools: '[issue-refund, send-receipt]',
        approvals: '{ issue-refund: blocked }',
      }),
    );
    await bureau.agents.refresh();

    const again = await ask(bureau, 'issue-refund', 'A2', first.contextId);

    expect(pendingOf(bureau, again.id)).toHaveLength(0);
    expect(executed).toEqual(['issue-refund:A1']);
  });

  it('refuses remember on a deny, a reject, and a human wait, before anything is decided', async () => {
    const { bureau } = await start();
    const first = await ask(bureau, 'issue-refund', 'A1');
    const [review] = pendingOf(bureau, first.id);
    if (review === undefined) throw new Error('Expected a review.');

    for (const decision of ['deny', 'reject'] as const) {
      const refused = await bureau.reviews
        .resolve({ id: review.id, decision, principal: BOB, remember: true, reason: 'No.' })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(BureauError);
      expect((refused as BureauError).code).toBe('BAD_REQUEST');
    }
    const human = await bureau.reviews
      .resolve({
        id: 'human-wait:run-1:answer:0',
        decision: 'approve',
        principal: BOB,
        remember: true,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect((human as BureauError).code).toBe('BAD_REQUEST');
    // The approval is still pending: nothing was decided.
    expect(pendingOf(bureau, first.id)).toHaveLength(1);
  });

  it('is not carried into a fork of the chat', async () => {
    const { bureau } = await start();
    const first = await ask(bureau, 'issue-refund', 'A1');
    await approveRemembering(bureau, first.id);
    const forked = await bureau.contexts.fork(first.contextId, {
      owner: ALICE,
      commandId: 'fork-grants',
      throughMessageId: null,
    });
    if (!('contextId' in forked)) throw new Error('Expected the fork to be made.');

    const forkedSession = await bureau.internals.sessionStore?.load(forked.contextId);
    expect(forkedSession?.metadata['approvalGrants']).toBeUndefined();
    const inFork = await ask(bureau, 'issue-refund', 'A2', forked.contextId);
    expect(pendingOf(bureau, inFork.id)).toHaveLength(1);
  });

  it('ends with the chat', async () => {
    const { bureau } = await start();
    const first = await ask(bureau, 'issue-refund', 'A1');
    await approveRemembering(bureau, first.id);
    const sessions = bureau.internals.sessionStore;
    const before = await sessions?.load(first.contextId);
    // The id the approval is bound to, version included (COR-1950).
    expect(before?.metadata['approvalGrants']).toEqual(['default:issue-refund@1.0.0']);

    await bureau.contexts.delete(first.contextId);

    expect(await sessions?.load(first.contextId)).toBeUndefined();
    // A chat made afterwards holds no grant.
    const fresh = await ask(bureau, 'issue-refund', 'A2');
    expect(pendingOf(bureau, fresh.id)).toHaveLength(1);
  });
});

describe('Retry after a failed reply (B06, row 20c)', () => {
  it('keeps the failed attempt in the stored chat, and the retried tool asks for approval again once its grant is forgotten', async () => {
    const { bureau } = await start();
    const first = await ask(bureau, 'issue-refund', 'A1');
    await approveRemembering(bureau, first.id);
    expect(executed).toEqual(['issue-refund:A1']);

    // The grant lets the refund run unasked, and the reply stops after it: it may have run.
    plan.tool = 'issue-refund';
    plan.orderId = 'A2';
    failing.after = 'issue-refund:A2';
    const failed = await bureau.tasks.start('helper', 'Go.', {
      principal: ALICE,
      contextId: first.contextId,
    });
    await waitForTaskState(bureau, failed.id);
    expect(bureau.tasks.detail(failed.id)?.status).toBe('error');
    expect(executed).toEqual(['issue-refund:A1', 'issue-refund:A2']);
    const stored = async () => {
      const session = await bureau.internals.sessionStore?.load(first.contextId);
      return session?.conversationHistory;
    };
    const before = await stored();
    const failedRows = before?.ids ?? [];
    // The failed attempt holds the call that ran.
    const calls = failedRows.flatMap((id) => before?.messages[id]?.toolCall ?? []);
    expect(calls.map((call) => call.arguments)).toContainEqual({ orderId: 'A2' });

    // Retry: the interrupted tool's grant is forgotten, and a new turn is sent over the same thread.
    expect(await bureau.contexts.forgetGrants(first.contextId, ['issue-refund'])).toEqual([
      'default:issue-refund@1.0.0',
    ]);
    asked.delete('issue-refund:A2');
    const retried = await ask(bureau, 'issue-refund', 'A2', first.contextId);

    // The call goes back through its approval instead of running a second time unasked.
    expect(pendingOf(bureau, retried.id)).toHaveLength(1);
    expect(executed).toEqual(['issue-refund:A1', 'issue-refund:A2']);
    // Every row of the failed attempt is still in the stored chat, in its place.
    const after = await stored();
    expect(after?.ids.slice(0, failedRows.length)).toEqual([...failedRows]);
    expect(after?.ids.length).toBeGreaterThan(failedRows.length);
    for (const id of failedRows) expect(after?.messages[id]).toEqual(before?.messages[id]);
  });
});

describe('Retry after a failed reply with a namespaced tool (B06, row 20c)', () => {
  it('forgets the grant by the name the stored call carries, so the retried refund asks again', async () => {
    const { bureau } = await start(undefined, undefined, '["shop:issue-refund"]');
    const first = await ask(bureau, 'shop__issue-refund', 'A1');
    await approveRemembering(bureau, first.id);
    const sessions = bureau.internals.sessionStore;
    const granted = await sessions?.load(first.contextId);
    expect(granted?.metadata['approvalGrants']).toEqual(['shop:issue-refund@1.0.0']);

    // The grant lets the refund run unasked, and the reply stops after it: it may have run.
    plan.tool = 'shop__issue-refund';
    plan.orderId = 'A2';
    failing.after = 'shop__issue-refund:A2';
    const failed = await bureau.tasks.start('helper', 'Go.', {
      principal: ALICE,
      contextId: first.contextId,
    });
    await waitForTaskState(bureau, failed.id);
    expect(bureau.tasks.detail(failed.id)?.status).toBe('error');
    expect(executed).toEqual(['shop:issue-refund:A1', 'shop:issue-refund:A2']);

    // Retry names the tool as the stored call does, which is what the page reads.
    const failedSession = await sessions?.load(first.contextId);
    const stored = failedSession?.conversationHistory;
    const names = (stored?.ids ?? []).flatMap((id) => stored?.messages[id]?.toolCall?.name ?? []);
    expect(names).toContain('shop__issue-refund');
    expect(await bureau.contexts.forgetGrants(first.contextId, ['shop__issue-refund'])).toEqual([
      'shop:issue-refund@1.0.0',
    ]);
    asked.delete('shop__issue-refund:A2');
    const retried = await ask(bureau, 'shop__issue-refund', 'A2', first.contextId);

    expect(pendingOf(bureau, retried.id)).toHaveLength(1);
    expect(executed).toEqual(['shop:issue-refund:A1', 'shop:issue-refund:A2']);
  });
});

describe('the record of a decided tool approval (COR-1828)', () => {
  it('keeps what was asked and who decided it, and nothing that could run the tool again', async () => {
    const storage = new MemoryStorage();
    const { bureau } = await start(undefined, storage);
    const first = await ask(bureau, 'issue-refund', 'A1');
    const [review] = pendingOf(bureau, first.id);
    if (review?.kind !== 'tool-approval') throw new Error('Expected a tool approval.');
    expect(review.approval.approvalToken).toBeDefined();

    await bureau.reviews.resolve({ id: review.id, decision: 'approve', principal: BOB });

    const [record] = await bureau.reviews.listResolved();
    expect(record).toMatchObject({
      decision: 'approve',
      decidedBy: BOB,
      owner: ALICE,
      review: {
        kind: 'tool-approval',
        id: review.id,
        runId: first.id,
        status: 'approved',
        approval: { toolName: 'issue-refund', arguments: { orderId: 'A1' } },
      },
    });
    expect(record?.decidedAt).toBeGreaterThan(0);
    const decoder = new TextDecoder();
    const stored: string[] = [];
    for await (const [key, value] of storage.scan(RESOLVED_REVIEW_KEY_PREFIX)) {
      stored.push(`${key}=${decoder.decode(value)}`);
    }
    expect(stored).toHaveLength(1);
    expect(stored[0]).not.toContain(review.approval.approvalToken as string);
    expect(stored[0]).not.toContain('approvalBinding');
    expect(await bureau.reviews.get(review.id)).toMatchObject({
      status: 'approved',
      resolvedBy: BOB,
      resolvedAt: record?.decidedAt,
    });
  });
});

describe('Allow for the rest of this chat, answered on an AG-UI resume (COR-1990)', () => {
  const OWNER = 'anonymous:local';

  /** Asks for a refund in `thread-1` through AG-UI, then answers its approval with Allow. */
  async function allowThroughResume(approvals?: string) {
    const { bureau } = await start(approvals);
    const handler = createBureauHandler(bureau, {
      unauthenticatedAccess: 'allow',
      agUi: {},
    });
    plan.tool = 'issue-refund';
    plan.orderId = 'A1';
    const asked = await readAgUiStream(await handler(startRequest(runAgentInput(), {}, 'helper')));
    const interrupt = (asked.at(-1)!.event as { outcome: { interrupts: Array<{ id: string }> } })
      .outcome.interrupts[0]!;
    const resumed = await readAgUiStream(
      await handler(
        startRequest(
          runAgentInput({
            runId: 'client-run-2',
            messages: [],
            resume: [
              {
                interruptId: interrupt.id,
                status: 'resolved',
                payload: { decision: 'approve', remember: true },
                metadata: { '@lostgradient/bureau': { round: 0 } },
              },
            ],
          }),
          {},
          'helper',
        ),
      ),
    );
    const grants = resumed
      .map((frame) => frame.event)
      .filter(
        (event) => event.type === EventType.CUSTOM && event.name === 'bureau.tool-grant-settled',
      );
    /** The next refund in the same chat, asked as the chat's owner. */
    const askAgain = async (orderId: string) => {
      plan.orderId = orderId;
      const task = await bureau.tasks.start('helper', 'Go.', {
        principal: OWNER,
        contextId: 'thread-1',
      });
      await task.result();
      return task.id;
    };
    return { bureau, grants, interruptId: interrupt.id, askAgain };
  }

  it('skips the tool’s next ask in the chat and says so', async () => {
    const { bureau, grants, interruptId, askAgain } = await allowThroughResume();

    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      value: { interruptId, toolName: 'issue-refund', remembered: true, loosened: true },
    });
    expect(executed).toEqual(['issue-refund:A1']);
    expect(pendingOf(bureau, await askAgain('A2'))).toHaveLength(0);
    expect(executed).toEqual(['issue-refund:A1', 'issue-refund:A2']);
  });

  it('says the grant did not loosen a tool its agent sets to always, which still asks', async () => {
    const { bureau, grants, askAgain } = await allowThroughResume('{ issue-refund: always }');

    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ value: { remembered: true, loosened: false } });
    expect(pendingOf(bureau, await askAgain('A2'))).toHaveLength(1);
  });
});

describe('Allow for the rest of this chat, in a tried agent’s chat (COR-1990)', () => {
  /** Tries a definition whose one tool asks, and returns the tried chat and the first approval. */
  async function tryAsking(
    approvals?: Record<string, 'always' | 'on-changes'>,
    storage?: MemoryStorage,
    onDiagnostic?: (diagnostic: BureauDiagnostic) => void,
  ) {
    const { bureau } = await start(undefined, storage, undefined, onDiagnostic);
    plan.tool = 'issue-refund';
    plan.orderId = 'A1';
    const tried = await bureau.agents.try(
      {
        name: 'Sketch',
        model: KNOWN_MODEL,
        tools: ['issue-refund'],
        ...(approvals === undefined ? {} : { approvals }),
        instructions: 'You are a sketch of an agent.\n',
      },
      'Go.',
      { principal: ALICE },
    );
    await waitForTaskState(bureau, tried.taskId);
    return { bureau, tried };
  }

  /** The next refund in the tried chat, asked as its owner. */
  async function askAgain(bureau: Bureau, tried: { agentName: string; contextId: string }) {
    plan.orderId = 'A2';
    const task = await bureau.tasks.start(tried.agentName, 'Go.', {
      principal: ALICE,
      contextId: tried.contextId,
    });
    await task.result();
    return task.id;
  }

  it('reports loosened: true for a tool that asks on changes, and the next call is not asked', async () => {
    const { bureau, tried } = await tryAsking();
    const resolved = await approveRemembering(bureau, tried.taskId);

    expect(resolved).toMatchObject({ remembered: true, loosened: true });
    expect(pendingOf(bureau, await askAgain(bureau, tried))).toHaveLength(0);
    expect(executed).toEqual(['issue-refund:A1', 'issue-refund:A2']);
  });

  it('reports loosened: false for a tool its tried definition sets to always, which asks again', async () => {
    const { bureau, tried } = await tryAsking({ 'issue-refund': 'always' });
    const resolved = await approveRemembering(bureau, tried.taskId);

    expect(resolved).toMatchObject({ remembered: true, loosened: false });
    expect(pendingOf(bureau, await askAgain(bureau, tried))).toHaveLength(1);
    expect(executed).toEqual(['issue-refund:A1']);
  });

  it('cancels a tried agent while its signed tool approval is still pending', async () => {
    const { bureau, tried } = await tryAsking({ 'issue-refund': 'always' });

    expect(await bureau.tasks.get(tried.taskId)).toMatchObject({ status: 'input-required' });
    expect(pendingOf(bureau, tried.taskId)).toHaveLength(1);
    expect(await bureau.tasks.cancel(tried.taskId)).toMatchObject({ receipt: 'canceled' });
    expect(await bureau.tasks.get(tried.taskId)).toMatchObject({ status: 'canceled' });
    expect(pendingOf(bureau, tried.taskId)).toHaveLength(0);
    expect(executed).toEqual([]);
  });

  it('cancels a management-started tried agent through its AG-UI run endpoint', async () => {
    const { bureau } = await start();
    plan.tool = 'issue-refund';
    plan.orderId = 'A1';
    const tried = await bureau.agents.try(
      {
        name: 'Sketch',
        model: KNOWN_MODEL,
        tools: ['issue-refund'],
        approvals: { 'issue-refund': 'always' },
        instructions: 'You are a sketch of an agent.\n',
      },
      'Go.',
      { principal: 'anonymous:local' },
    );
    await waitForTaskState(bureau, tried.taskId);
    expect(await bureau.tasks.get(tried.taskId)).toMatchObject({ status: 'input-required' });

    const handler = createBureauHandler(bureau, { unauthenticatedAccess: 'allow', agUi: {} });
    const response = await handler(
      new Request(`http://localhost/ag-ui/runs/${encodeURIComponent(tried.taskId)}/cancel`, {
        method: 'POST',
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ runId: tried.taskId, status: 'aborting' });
    expect(await bureau.tasks.get(tried.taskId)).toMatchObject({ status: 'canceled' });
    expect(pendingOf(bureau, tried.taskId)).toHaveLength(0);
    const messages = await handler(
      new Request(`http://localhost/ag-ui/threads/${encodeURIComponent(tried.contextId)}/messages`),
    );
    expect(messages.status).toBe(200);
    const transcript = JSON.stringify(await messages.json());
    expect(transcript).not.toContain('action_required');
    expect(transcript).toContain('"outcome":"error"');
    expect(transcript).toContain('Tool approval was canceled because the run was stopped.');
    expect(executed).toEqual([]);
  });

  it('publishes one review cancellation when Stop is requested twice for a tried agent', async () => {
    const { bureau, tried } = await tryAsking({ 'issue-refund': 'always' });
    const canceled: unknown[] = [];
    const subscription = bureau.subscribe('review.canceled', (event) => canceled.push(event));
    try {
      const outcomes = await Promise.all([
        bureau.tasks.cancel(tried.taskId),
        bureau.tasks.cancel(tried.taskId),
      ]);

      expect(outcomes).toContainEqual({ receipt: 'canceled' });
      expect(await bureau.tasks.get(tried.taskId)).toMatchObject({ status: 'canceled' });
      expect(canceled).toHaveLength(1);
      expect(executed).toEqual([]);
    } finally {
      subscription.unsubscribe();
    }
  });

  it('publishes the cancellation when its deduplicated audit write fails', async () => {
    let failAuditWrite = true;
    const storage = new Proxy(new MemoryStorage(), {
      get(target, property) {
        const member = Reflect.get(target, property, target) as unknown;
        if (typeof member !== 'function') return member;
        if (property !== 'conditionalBatch') return member.bind(target);
        return (...args: unknown[]) => {
          if (
            failAuditWrite &&
            JSON.stringify(args).includes('audit-dedupe:v1:review.canceled')
          ) {
            failAuditWrite = false;
            return Promise.reject(new Error('audit write unavailable'));
          }
          return (member as (...arguments_: unknown[]) => unknown).apply(target, args);
        };
      },
    }) as MemoryStorage;
    const diagnostics: BureauDiagnostic[] = [];
    const { bureau, tried } = await tryAsking(
      { 'issue-refund': 'always' },
      storage,
      (diagnostic) => diagnostics.push(diagnostic),
    );
    const canceled: unknown[] = [];
    const subscription = bureau.subscribe('review.canceled', (event) => canceled.push(event));
    try {
      expect(await bureau.tasks.cancel(tried.taskId)).toMatchObject({ receipt: 'canceled' });
      expect(canceled).toHaveLength(1);
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          scope: 'audit-trail',
          message: expect.stringContaining('Could not record the canceled closing'),
        }),
      );
    } finally {
      subscription.unsubscribe();
    }
  });

  it('leaves a tried approval with its owner when peer and owner cancel endpoints race', async () => {
    const storage = new MemoryStorage();
    const first = await start(undefined, storage);
    const second = await start(undefined, storage);
    plan.tool = 'issue-refund';
    plan.orderId = 'A1';
    const tried = await first.bureau.agents.try(
      {
        name: 'Sketch',
        model: KNOWN_MODEL,
        tools: ['issue-refund'],
        approvals: { 'issue-refund': 'always' },
        instructions: 'You are a sketch of an agent.\n',
      },
      'Go.',
      { principal: ALICE },
    );
    await waitForTaskState(first.bureau, tried.taskId);
    expect(pendingOf(second.bureau, tried.taskId)).toEqual([]);
    const ownerCanceled: unknown[] = [];
    const peerCanceled: unknown[] = [];
    const firstSubscription = first.bureau.subscribe('review.canceled', (event) =>
      ownerCanceled.push(event),
    );
    const secondSubscription = second.bureau.subscribe('review.canceled', (event) =>
      peerCanceled.push(event),
    );
    try {
      const ownerHandler = createBureauHandler(first.bureau, {
        unauthenticatedAccess: 'allow',
        agUi: {},
      });
      const peerHandler = createBureauHandler(second.bureau, {
        unauthenticatedAccess: 'allow',
        agUi: {},
      });
      const [ownerResponse, peerResponse] = await Promise.all([
        ownerHandler(cancelRequest(tried.taskId)),
        peerHandler(cancelRequest(tried.taskId)),
      ]);

      expect(ownerResponse.status).toBe(200);
      expect(peerResponse.status).toBe(200);
      expect(await ownerResponse.json()).toMatchObject({ runId: tried.taskId, status: 'aborting' });
      // The peer observes the owner's committed terminal task rather than claiming a cancellation.
      expect(await peerResponse.json()).toMatchObject({ runId: tried.taskId, status: 'completed' });
      expect(await first.bureau.tasks.get(tried.taskId)).toMatchObject({ status: 'canceled' });
      expect(await second.bureau.tasks.get(tried.taskId)).toMatchObject({ status: 'canceled' });
      const repeatedPeerResponse = await peerHandler(cancelRequest(tried.taskId));
      expect(repeatedPeerResponse.status).toBe(200);
      expect(await repeatedPeerResponse.json()).toMatchObject({
        runId: tried.taskId,
        status: 'aborted',
      });
      expect(ownerCanceled).toHaveLength(1);
      expect(peerCanceled).toEqual([]);
      expect(executed).toEqual([]);
    } finally {
      firstSubscription.unsubscribe();
      secondSubscription.unsubscribe();
    }
  });

  it('reports a conflict when approval consumes the binding before Stop can cancel it', async () => {
    const { bureau, tried } = await tryAsking({ 'issue-refund': 'always' });
    const task = await bureau.tasks.get(tried.taskId);
    if (task === undefined) throw new Error('The tried task was not recorded.');
    const handler = aliceHandlerOver({
      ...bureau,
      tasks: {
        ...bureau.tasks,
        cancel: async () => ({ receipt: 'rejected' as const, reason: 'already-terminal' as const }),
        get: async () => ({ ...task, status: 'input-required' as const }),
      },
    });

    const response = await handler(cancelRequest(tried.taskId));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'Conflict' });
    expect(executed).toEqual([]);
  });
});
