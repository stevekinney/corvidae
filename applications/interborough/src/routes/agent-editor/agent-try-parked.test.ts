/**
 * Try it, when the run parks: a question the agent asks is shown in Try it, so the person answers
 * it knowingly; a tool that asks first is the shared approval row in Try it, with the context line
 * that the test chat runs for real, and Approve answers this test run (rows 43d, 43e). An agent
 * with `references` is tried without them, and Try it names them.
 */
import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { AGENT_EDITOR_COPY } from '~/src/application/copy/agents.ts';
import {
  catalogFixture,
  installBureauStub,
  readyAgent,
  type BureauStub,
} from '~/src/lib/bureau-stub.test-support.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import Harness from './agent-editor-test-harness.test-harness.svelte';

const copy = AGENT_EDITOR_COPY;
const TRIED = { contextId: 'ctx-1', agentName: 'try:one', taskId: 'task-1' };

const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

const QUESTION = {
  id: 'human-wait:native-1:environment:0',
  reason: 'human-wait',
  message: 'Which environment should the release go to?',
  responseSchema: {
    type: 'object',
    properties: {
      decision: { enum: ['approve', 'deny', 'reject'] },
      answer: { type: 'string', enum: ['staging', 'production'] },
    },
    required: ['decision'],
  },
};

const APPROVAL = {
  id: 'approval:native-1:call-refund',
  reason: 'tool-approval',
  toolCallId: 'call-refund',
  message: 'Refund order-1001?',
};

/**
 * The thread as the Bureau opens an attach with it: the message the person sent and, for an
 * approval, the call and its result waiting on a person, in the shape the Bureau writes. Try it
 * joins the run the Bureau started, so its first stream is an attach, and an attach always opens
 * with the thread.
 */
function thread(withCall: boolean): unknown {
  return {
    type: 'MESSAGES_SNAPSHOT',
    messages: [
      { id: 'user-1', role: 'user', content: 'Refund it' },
      ...(withCall
        ? [
            {
              id: 'step-1',
              role: 'assistant',
              toolCalls: [
                {
                  id: 'call-refund',
                  type: 'function',
                  function: { name: 'issue-refund', arguments: '{"cents":4200}' },
                },
              ],
            },
            {
              id: 'result-1',
              role: 'tool',
              toolCallId: 'call-refund',
              content: 'requires approval',
              metadata: {
                'conversationalist:toolResult': {
                  outcome: 'action_required',
                  action: {
                    type: 'approval',
                    message: APPROVAL.message,
                    risk: 'high',
                    operation: { argsPreview: { cents: 4200 }, kind: 'other' },
                    policyVersion: 'policy:1',
                    idempotencyKey: APPROVAL.id,
                  },
                  content: 'requires approval',
                },
              },
            },
          ]
        : []),
    ],
  };
}

/** The events of the tried run, parked on `interrupt`; an approval comes with the call it is for. */
function parkedRun(interrupt: unknown, withCall: boolean): readonly unknown[] {
  return [
    {
      type: 'RUN_STARTED',
      threadId: TRIED.contextId,
      runId: 'run-1',
      metadata: { '@lostgradient/bureau': { runId: 'native-1' } },
    },
    thread(withCall),
    ...(withCall
      ? [
          { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
          { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{"cents":4200}' },
          { type: 'TOOL_CALL_END', toolCallId: 'call-refund' },
          {
            type: 'TOOL_CALL_RESULT',
            messageId: 'result-1',
            toolCallId: 'call-refund',
            content: 'requires approval',
            role: 'tool',
          },
        ]
      : []),
    {
      type: 'RUN_FINISHED',
      threadId: TRIED.contextId,
      runId: 'run-1',
      metadata: { '@lostgradient/bureau': { runId: 'native-1' } },
      outcome: { type: 'interrupt', interrupts: [interrupt] },
    },
  ];
}

/** The bodies of the runs the page started after the first, which carry an answer. */
let resumes: { resume?: unknown }[] = [];
let cancels: string[] = [];
let stub: BureauStub | undefined;
let restoreRun: (() => void) | undefined;

beforeEach(() => {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  router.navigate('/', { replace: true });
});

afterEach(() => {
  stub?.restore();
  stub = undefined;
  restoreRun?.();
  restoreRun = undefined;
});

/** A Bureau whose tried run is parked on `interrupt`; the editor shows `agent`. */
function park(interrupt: unknown, withCall: boolean, agent = readyAgent()): BureauStub {
  resumes = [];
  cancels = [];
  restoreRun = installFetchImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/runs/native-1/cancel')) {
      cancels.push(`${init?.method ?? 'GET'} ${url}`);
      return Response.json({});
    }
    if (url.includes('/runs/native-1')) {
      return sse([
        {
          type: 'RUN_FINISHED',
          threadId: TRIED.contextId,
          runId: 'native-1',
          outcome: { type: 'canceled' },
        },
      ]);
    }
    if (url.includes('/agents/')) {
      resumes.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      return sse([
        { type: 'RUN_STARTED', threadId: TRIED.contextId, runId: 'run-2' },
        {
          type: 'RUN_FINISHED',
          threadId: TRIED.contextId,
          runId: 'run-2',
          outcome: { type: 'success' },
        },
      ]);
    }
    if (url.endsWith('/messages')) {
      return Response.json({ threadId: TRIED.contextId, messages: [] });
    }
    if (url.includes('/threads/')) return sse(parkedRun(interrupt, withCall));
    return new Response('Not found', { status: 404 });
  });
  stub = installBureauStub(
    {
      'bureau.agents.catalog': () => catalogFixture(),
      'bureau.agents.definitions.get': () => agent,
      'bureau.agents.definitions.revisions': () => ({ revisions: [] }),
      'bureau.agents.versions.list': () => ({ versions: [] }),
      'bureau.agents.try': () => TRIED,
      'bureau.contexts.delete': (params) => ({
        contextId: params['contextId'],
        receipt: 'applied',
      }),
    },
    { passThrough: true },
  );
  return stub;
}

function mount() {
  return render(Harness, { props: { id: 'researcher' } } as never);
}

type View = ReturnType<typeof mount>;

/** Starts a chat from the Try it panel beside the form (desktop width). */
async function startChat(view: View): Promise<void> {
  await fireEvent.input(await view.findByRole('textbox', { name: 'Message' }), {
    target: { value: 'Refund it' },
  });
  await fireEvent.click(view.getByRole('button', { name: /^Send/ }));
}

describe('Try it, parked on a question', () => {
  test('shows the question in Try it', async () => {
    park(QUESTION, false);
    const view = mount();
    await startChat(view);

    const question = await view.findByTestId('agent-try-question');
    expect(question.textContent).toContain(QUESTION.message);
    // The trial goes on: it is waiting for the answer, not over.
    expect(view.getByRole('region', { name: copy.try.chatLabel })).not.toBeNull();
    expect(view.queryByTestId('agent-try-failure')).toBeNull();
  });

  test('answers it from Try it, and the run goes on with the answer', async () => {
    park(QUESTION, false);
    const view = mount();
    await startChat(view);

    await fireEvent.click(await view.findByRole('radio', { name: 'production' }));

    await waitFor(() => expect(resumes).toHaveLength(1));
    expect(JSON.stringify(resumes[0]?.resume)).toContain('production');
  });
});

describe('Try it, parked on an approval', () => {
  test('shows the shared approval row with the test chat context, and keeps the trial going', async () => {
    const calls = park(APPROVAL, true);
    const view = mount();
    await startChat(view);

    // Approve is offered once the run is parked, not while it is still being read.
    await view.findByRole('button', { name: /^Approve\b/ });
    const approval = await view.findByTestId('agent-try-approval');
    expect(approval.textContent).toContain(copy.try.waitingOn('Issue refund'));
    expect(approval.textContent).toContain(copy.try.testChat);
    // The tool's own question, which differs from the reason its result row carries.
    expect(approval.textContent).toContain('Refund order-1001?');
    expect(within(approval).getByRole('button', { name: /^Approve\b/ })).not.toBeNull();
    expect(within(approval).getByRole('button', { name: /^Deny/ })).not.toBeNull();
    // The trial goes on, and nothing is deleted.
    expect(view.getByRole('region', { name: copy.try.chatLabel })).not.toBeNull();
    expect(view.queryByTestId('agent-try-failure')).toBeNull();
    expect(calls.callsTo('bureau.contexts.delete')).toEqual([]);
  });

  test('Approve answers this test run', async () => {
    park(APPROVAL, true);
    const view = mount();
    await startChat(view);

    // The approval is held while the run is still being read, and Approve is offered once it is
    // parked; `Approving…` is the held button.
    const approve = await view.findByRole('button', { name: /^Approve\b/ });
    expect(approve.closest('[data-testid="agent-try-approval"]')).not.toBeNull();
    await fireEvent.click(approve);

    await waitFor(() => expect(resumes).toHaveLength(1));
    const resume = JSON.stringify(resumes[0]?.resume);
    expect(resume).toContain(APPROVAL.id);
    expect(resume).toContain('approve');
  });

  test('Stop cancels the parked native run once and a late approval cannot resume it', async () => {
    park(APPROVAL, true);
    const view = mount();
    await startChat(view);

    await view.findByRole('button', { name: /^Approve\b/ });
    const stop = view.getByRole('button', { name: 'Stop generating' });
    await fireEvent.click(stop);
    await fireEvent.click(stop);

    await waitFor(() => expect(cancels).toHaveLength(1));
    expect(cancels[0]).toContain('/runs/native-1/cancel');
    // A delayed click reaches the stale approval card but cannot restart the cancelled trial.
    await fireEvent.click(view.getByRole('button', { name: /^Approve\b/ }));
    await waitFor(() => expect(resumes).toEqual([]));
  });
});

describe('Try it, on an agent with references', () => {
  test('names the documents it runs without, and sends none', async () => {
    const file = readyAgent();
    const calls = park(QUESTION, false, {
      ...file,
      definition:
        file.definition === null
          ? null
          : { ...file.definition, references: ['notes.md', 'style.md'] },
    });
    const view = mount();

    const note = await view.findByTestId('agent-try-left-out');
    expect(note.textContent?.trim()).toBe(copy.try.leftOut(['notes.md', 'style.md']));

    await fireEvent.input(await view.findByRole('textbox', { name: 'Message' }), {
      target: { value: 'Hi' },
    });
    await fireEvent.click(view.getByRole('button', { name: /^Send/ }));
    await view.findByRole('region', { name: copy.try.chatLabel });
    const sent = calls.callsTo('bureau.agents.try')[0]?.params['definition'];
    expect(sent).not.toHaveProperty('references');
  });
});
