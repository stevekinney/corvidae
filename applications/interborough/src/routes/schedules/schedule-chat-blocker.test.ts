/**
 * The page of a schedule that can't go on in its chat (COR-3729): what it says for each cause, that
 * Run now and the Active switch are off, and that "Continue in a new chat" is the one way on, taken
 * only when a person asks for it.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import ToastHost from '~/src/application/toast-host.svelte';
import { router } from '~/src/lib/router.svelte.ts';
import type { AuthorizationScope } from '~/src/lib/scopes.svelte.ts';
import {
  codeDefinition,
  emptyWorld,
  installWorkflowWorld,
  scheduleFixture,
  workflowFaults,
  type WorkflowStub,
} from '~/src/lib/workflow-world.test-support.ts';
import IndexHarness from './index-test-harness.test-harness.svelte';

let stub: WorkflowStub | undefined;

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
});

const DAILY = 'daily';
const DAY = 24 * 60 * 60_000;

const CAUSES = [
  ['chat-deleted', 'Its chat was deleted'],
  ['chat-archived', 'Its chat is archived'],
  ['chat-of-another-agent', 'Its chat belongs to another agent'],
  ['chat-not-found', 'Its chat can’t be found'],
] as const;

function open(
  options: {
    readonly chat?: string;
    readonly scopes?: readonly AuthorizationScope[];
    readonly path?: string;
    readonly paused?: boolean;
  } = {},
) {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  const held = options.chat !== undefined;
  stub = installWorkflowWorld(
    emptyWorld({
      definitions: [codeDefinition('agentRun')],
      schedules: [
        scheduleFixture(DAILY, 'agentRun', {
          description: 'Daily summary',
          cronExpression: '0 9 * * *',
          revision: 3,
          // The engine holds it paused; the Bureau reads it as the active schedule it was. A paused
          // schedule keeps the time of the run it would have made, which is days ago here.
          status: held ? 'paused' : 'active',
          nextFireAt: Date.now() + (held ? -3 * DAY : DAY),
        }),
      ],
      scheduleAgents: { [DAILY]: 'assistant' },
      scheduleInputs: { [DAILY]: 'Summarize yesterday’s chats.' },
      scheduleContinuing: [DAILY],
      agentModels: { assistant: null },
      agents: [{ name: 'assistant', displayName: 'Assistant', media: null }],
      ...(options.chat === undefined
        ? {}
        : {
            scheduleBlockers: {
              [DAILY]: {
                chat: options.chat,
                status: options.paused === true ? ('paused' as const) : ('active' as const),
              },
            },
          }),
    }),
  );
  router.navigate(options.path ?? `/schedules/${DAILY}`, { replace: true });
  return render(IndexHarness, {
    props: { client: stub.client, externalBureau: true, scopes: options.scopes },
  });
}

const headerStatus = () =>
  document
    .querySelector('.cinder-page-header [data-status-word]')
    ?.getAttribute('data-status-word');

describe('a schedule that can’t go on in its chat', () => {
  test.each(CAUSES)('%s says one sentence and one action, with Run now off', async (chat, says) => {
    const { findByTestId, findByRole, queryByRole } = open({ chat });

    const reasons = within(await findByTestId('schedule-blockers'));
    expect(reasons.getAllByRole('listitem')).toHaveLength(1);
    expect(reasons.getByText(says)).not.toBeNull();
    expect(reasons.getAllByRole('button').map((button) => button.textContent.trim())).toEqual([
      'Continue in a new chat',
    ]);

    expect(headerStatus()).toBe('Needs attention');
    // Its switch would claim that it is on, and it has no run coming, not even one that is overdue.
    expect(queryByRole('switch')).toBeNull();
    expect(document.querySelector('.cinder-page-header')?.textContent).toContain('No next run.');
    expect(document.querySelectorAll('li[data-cinder-kind="event"]')).toHaveLength(0);
    const runNow = await findByRole('button', { name: 'Run now' });
    expect(runNow.getAttribute('aria-disabled')).toBe('true');
    expect(
      document.getElementById(runNow.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(`${says}.`);
    await fireEvent.click(runNow);
    expect(stub?.callsTo('bureau.schedules.runnow')).toHaveLength(0);
    // Reading the page changes nothing.
    expect(stub?.callsTo('bureau.schedules.update')).toHaveLength(0);
  });

  test('goes on in a new chat from its action, under the revision the page read', async () => {
    const { findByTestId, queryByTestId } = open({ chat: 'chat-deleted' });
    const action = within(await findByTestId('schedule-blockers')).getByRole('button', {
      name: 'Continue in a new chat',
    });
    expect(action.hasAttribute('data-changes')).toBe(true);

    await fireEvent.click(action);

    await waitFor(() => expect(stub?.callsTo('bureau.schedules.update')).toHaveLength(1));
    expect(stub?.callsTo('bureau.schedules.update')[0]?.params).toEqual({
      scheduleId: DAILY,
      spec: '0 9 * * *',
      continueChat: true,
      expectedRevision: 3,
    });
    await waitFor(() => expect(queryByTestId('schedule-blockers') === null).toBe(true));
  });

  test('says the schedule changed when it did since the page read it', async () => {
    const { findByTestId, findByText } = open({ chat: 'chat-deleted' });
    const action = within(await findByTestId('schedule-blockers')).getByRole('button');
    stub?.on('bureau.schedules.update', () => {
      throw workflowFaults.staleSchedule(3, 4);
    });

    await fireEvent.click(action);

    expect(await findByText(/changed since/)).not.toBeNull();
  });

  test('says it was not changed when the Bureau refuses, with the reason', async () => {
    render(ToastHost);
    const { findByTestId, findByText } = open({ chat: 'chat-deleted' });
    const action = within(await findByTestId('schedule-blockers')).getByRole('button');
    stub?.on('bureau.schedules.update', () => {
      throw workflowFaults.unavailable();
    });

    await fireEvent.click(action);

    expect(await findByText(/The schedule was not moved to a new chat/)).not.toBeNull();
  });

  test('has its action off for someone who may only read schedules', async () => {
    const { findByTestId } = open({ chat: 'chat-deleted', scopes: ['schedules:read'] });

    const action = within(await findByTestId('schedule-blockers')).getByRole('button');

    expect(action).toHaveProperty('disabled', true);
  });

  test('says why for a paused schedule too, which stays Paused', async () => {
    const { findByTestId } = open({ chat: 'chat-archived', paused: true });

    const reasons = within(await findByTestId('schedule-blockers'));

    expect(reasons.getByText('Its chat is archived')).not.toBeNull();
    expect(headerStatus()).toBe('Paused');
  });

  test('has no reason and Run now on while its chat is fine', async () => {
    const { findByRole, queryByTestId } = open();

    const runNow = await findByRole('button', { name: 'Run now' });

    await waitFor(() => expect(runNow.hasAttribute('aria-disabled')).toBe(false));
    expect(queryByTestId('schedule-blockers')).toBeNull();
    expect(await findByRole('switch', { name: 'Active, Daily summary schedule' })).toHaveProperty(
      'checked',
      true,
    );
  });
});
