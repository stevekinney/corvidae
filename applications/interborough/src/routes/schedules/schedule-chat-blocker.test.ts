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

  test('goes on in a new chat from its action, under the revision the page read, and says so', async () => {
    render(ToastHost);
    const { findByTestId, findByText, queryByTestId } = open({ chat: 'chat-deleted' });
    const action = within(await findByTestId('schedule-blockers')).getByRole('button', {
      name: 'Continue in a new chat',
    });
    expect(action.hasAttribute('data-changes')).toBe(true);

    action.focus();
    await fireEvent.click(action);

    await waitFor(() => expect(stub?.callsTo('bureau.schedules.update')).toHaveLength(1));
    expect(stub?.callsTo('bureau.schedules.update')[0]?.params).toEqual({
      scheduleId: DAILY,
      spec: '0 9 * * *',
      continueChat: true,
      expectedRevision: 3,
    });
    await waitFor(() => expect(queryByTestId('schedule-blockers') === null).toBe(true));
    expect(await findByText(/The next run starts a new chat\./)).not.toBeNull();
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'));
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

  test('says that it can’t yet when the Bureau refuses, keeps the focus, and takes that back once it can', async () => {
    render(ToastHost);
    const { findByTestId, findByText, queryAllByText } = open({ chat: 'chat-deleted' });
    const action = within(await findByTestId('schedule-blockers')).getByRole('button');
    const refuses = { now: true };
    const saved = Promise.withResolvers<void>();
    stub?.on('bureau.schedules.update', async () => {
      if (refuses.now) throw workflowFaults.unavailable();
      await saved.promise;
      delete stub?.world.scheduleBlockers[DAILY];
      return { id: DAILY, status: 'active', revision: 4 };
    });
    const refused = /The schedule can’t continue in a new chat yet/;

    action.focus();
    await fireEvent.click(action);
    expect(await findByText(refused)).not.toBeNull();
    await waitFor(() => expect(action.getAttribute('aria-busy')).not.toBe('true'));
    expect(document.activeElement).toBe(action);

    // A second refusal takes the place of the first.
    await fireEvent.click(action);
    await waitFor(() => expect(stub?.callsTo('bureau.schedules.update')).toHaveLength(2));
    await waitFor(() => expect(action.getAttribute('aria-busy')).not.toBe('true'));
    await waitFor(() => expect(queryAllByText(refused).length).toBe(1));

    refuses.now = false;
    await fireEvent.click(action);
    // While it is saved the button is busy and keeps the focus too.
    await waitFor(() => expect(action.getAttribute('aria-busy')).toBe('true'));
    expect(action).toHaveProperty('disabled', false);
    expect(document.activeElement).toBe(action);
    saved.resolve();
    expect(await findByText(/The next run starts a new chat\./)).not.toBeNull();
    await waitFor(() => expect(queryAllByText(refused).length).toBe(0));
  });

  test('a write refused as stale after the person left names its schedule', async () => {
    render(ToastHost);
    const { findByTestId, findByText, queryByTestId } = open({ chat: 'chat-deleted' });
    const answered = Promise.withResolvers<void>();
    stub?.on('bureau.schedules.update', async () => {
      await answered.promise;
      throw workflowFaults.staleSchedule(3, 4);
    });

    await fireEvent.click(within(await findByTestId('schedule-blockers')).getByRole('button'));
    await waitFor(() => expect(stub?.callsTo('bureau.schedules.update')).toHaveLength(1));
    router.navigate('/schedules');
    await waitFor(() => expect(queryByTestId('schedule-blockers') === null).toBe(true));
    answered.resolve();

    expect(
      await findByText(/yet \(Daily summary\)\. Someone or something changed it first/),
    ).not.toBeNull();
  });

  test.each([
    { when: 'while the page is open', late: false },
    { when: 'after the person left, naming its schedule', late: true },
  ])('a refusal that arrives $when is gone once a page opened later succeeds', async ({ late }) => {
    render(ToastHost);
    const { findByTestId, findByText, queryAllByText, queryByTestId } = open({
      chat: 'chat-deleted',
    });
    const answered = Promise.withResolvers<void>();
    let refuses = true;
    stub?.on('bureau.schedules.update', async () => {
      if (refuses) {
        if (late) await answered.promise;
        throw workflowFaults.unavailable();
      }
      delete stub?.world.scheduleBlockers[DAILY];
      return { id: DAILY, status: 'active', revision: 4 };
    });
    const refused = /The schedule can’t continue in a new chat yet/;
    const press = async () =>
      fireEvent.click(within(await findByTestId('schedule-blockers')).getByRole('button'));

    await press();
    await waitFor(() => expect(stub?.callsTo('bureau.schedules.update')).toHaveLength(1));
    if (!late) expect(await findByText(refused)).not.toBeNull();
    router.navigate('/schedules');
    await waitFor(() => expect(queryByTestId('schedule-blockers') === null).toBe(true));
    // Nothing on the list says which schedule it was about, so it goes with the page.
    await waitFor(() => expect(queryAllByText(refused).length).toBe(0));
    if (late) {
      answered.resolve();
      expect(
        await findByText(/The schedule can’t continue in a new chat yet \(Daily summary\)\./),
      ).not.toBeNull();
    }

    refuses = false;
    router.navigate(`/schedules/${DAILY}`);
    await press();
    expect(await findByText(/The next run starts a new chat\./)).not.toBeNull();
    await waitFor(() => expect(queryAllByText(refused).length).toBe(0));
  });

  test('says why its action is off to someone who may only read schedules', async () => {
    const { findByTestId } = open({ chat: 'chat-deleted', scopes: ['schedules:read'] });

    const action = within(await findByTestId('schedule-blockers')).getByRole('button');

    // It keeps its place in the tab order, so the reason is read where it is felt.
    expect(action).toHaveProperty('disabled', false);
    expect(action.getAttribute('aria-disabled')).toBe('true');
    const says = 'You don’t have permission to change schedules.';
    const described = action.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe(says);
    const shown = () =>
      document.querySelector('[role="tooltip"][data-cinder-visible]')?.textContent ?? '';
    expect(shown()).toBe('');
    // The reason is on screen for a keyboard, as it is for a pointer, and a press leaves it there.
    action.focus();
    await waitFor(() => expect(shown()).toBe(says));
    await fireEvent.click(action);
    expect(shown()).toBe(says);
    expect(stub?.callsTo('bureau.schedules.update')).toHaveLength(0);
  });

  test('says why for a paused schedule too, whose switch stays off and says the same', async () => {
    const { findByTestId, findByRole, queryByText } = open({ chat: 'chat-archived', paused: true });

    const reasons = within(await findByTestId('schedule-blockers'));

    expect(reasons.getByText('Its chat is archived')).not.toBeNull();
    expect(headerStatus()).toBe('Paused');
    const toggle = await findByRole('switch');
    expect(toggle.getAttribute('aria-readonly')).toBe('true');
    const described = toggle.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe('Its chat is archived.');
    await fireEvent.click(toggle);
    expect(stub?.callsTo('bureau.schedules.resume')).toHaveLength(0);
    // Turning it on is not what makes it run again.
    expect(queryByText(/It runs again when/)).toBeNull();
  });

  test('has no next runs in its edit form, which says why, unless the edit gives it a new chat', async () => {
    const { findByTestId, findByRole } = open({
      chat: 'chat-deleted',
      path: `/schedules/${DAILY}/edit`,
    });
    const when = await findByTestId('schedule-when');
    const listed = () =>
      [...when.querySelectorAll('.cinder-schedule-builder__preview-item')].map((item) =>
        item.textContent?.trim(),
      );
    await waitFor(() => expect(listed()).toEqual(['Its chat was deleted.']));

    // Each run in a chat of its own needs no chat to go on in.
    await fireEvent.click(await findByRole('switch', { name: /Continue one chat/ }));
    await waitFor(() => expect(listed()).toHaveLength(3));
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
