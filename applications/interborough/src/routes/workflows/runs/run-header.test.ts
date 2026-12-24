/**
 * The run page's one header: what ran, one status, Open chat, Cancel run, and a More menu with
 * the actions on a run the workflow engine holds, the two that cannot be undone behind a
 * confirmation.
 */
import { cleanup, fireEvent, render, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
import ToastHost from '~/src/application/toast-host.svelte';
import { taskFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import { dayStamp } from '~/src/lib/format/clock.ts';
import { router } from '~/src/lib/router.svelte.ts';
import type { WorkflowContextualAction } from '../detail/workflow-status.ts';
import RunHeaderHarness from './run-header.test-harness.svelte';
import { durationWords } from './run-rows.ts';

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');

afterEach(() => {
  cleanup();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand);
  else Reflect.deleteProperty(document, 'execCommand');
});

/**
 * Stands in for the two places Cinder's `copyToClipboard` writes: the native Async Clipboard API
 * (`native`) and the `document.execCommand('copy')` fallback (`legacy`, which records the text of
 * the textarea it selects). The helper's own cases are tested in Cinder.
 */
function stubClipboard(behavior: {
  native: 'accepts' | 'rejects' | 'unavailable';
  legacy: 'unused' | 'succeeds' | 'returns-false' | 'throws';
}) {
  const nativeWrites: string[] = [];
  const legacyCopies: string[] = [];
  if (behavior.native === 'unavailable') {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  } else {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          nativeWrites.push(text);
          if (behavior.native === 'rejects') throw new Error('denied');
        },
      },
    });
  }
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: (command: string) => {
      expect(command).toBe('copy');
      legacyCopies.push(document.querySelector('textarea')?.value ?? '');
      if (behavior.legacy === 'throws') throw new Error('not allowed');
      return behavior.legacy === 'succeeds';
    },
  });
  return { nativeWrites, legacyCopies };
}

function renderHeader(props: Record<string, unknown> = {}) {
  return render(RunHeaderHarness, {
    props: { runId: 'run-1', title: 'echo', fallbackTitle: 'Run', status: 'Running', ...props },
  } as never);
}

async function openMenu(view: ReturnType<typeof renderHeader>): Promise<void> {
  await fireEvent.click(view.getByRole('button', { name: 'More actions' }));
}

describe('the run page header', () => {
  test('names what ran as an identifier, with one status and when the run started', () => {
    const view = renderHeader({ startedAt: Date.now() - 60_000, tookMilliseconds: 125_000 });

    const heading = view.getByRole('heading', { level: 1 });
    expect(heading.querySelector('code.ib-identifier')?.textContent).toBe('echo');
    expect(view.container.querySelectorAll('[data-status-word]').length).toBe(1);
    expect(view.container.querySelector('[data-status-word]')?.textContent).toContain('Running');
    expect(view.container.textContent).toContain(`took ${durationWords(125_000)}`);
  });

  test('says when the run started as a day and a time, and how long a canceled run ran', () => {
    const startedAt = Date.parse('2026-10-30T10:07:00-05:00');
    const view = renderHeader({
      status: 'Canceled',
      startedAt,
      tookMilliseconds: 72_000,
      tookWord: 'ran',
    });

    const line = view.container.querySelector('time');
    expect(line?.textContent).toBe(dayStamp(startedAt));
    expect(line?.getAttribute('datetime')).toBe(new Date(startedAt).toISOString());
    expect(view.container.textContent).toContain('ran 1\u00a0min 12\u00a0s');
    expect(view.container.textContent).not.toContain('took');
  });

  test('says what a run that has not ended is doing after the time: the phrases, then the signals it waits for', () => {
    const view = renderHeader({
      status: 'Waiting',
      startedAt: Date.parse('2026-11-02T09:50:00-06:00'),
      phrases: ['12 s so far'],
      waitingForSignals: ['notes-approved'],
    });

    const line = view.container.textContent ?? '';
    expect(view.container.querySelector('[data-status-word]')?.textContent).toContain('Waiting');
    // Each piece is its own element, set apart by space: no comma joins one to the next.
    const pieces = [...view.container.querySelectorAll('.ib-fact-line > *')].map((piece) =>
      piece.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(pieces).toEqual([
      'Waiting',
      dayStamp(Date.parse('2026-11-02T09:50:00-06:00')).replace(/\s+/g, ' '),
      '12 s so far',
      expect.stringMatching(/^waiting for signal notes-approved$/i),
    ]);
    expect(line).not.toContain(' ,');
    expect(
      [...view.container.querySelectorAll('code.ib-identifier')].map((code) => code.textContent),
    ).toContain('notes-approved');
  });

  test('leaves out the day and time when the phrases say how long ago the run started (row 54l)', () => {
    const view = renderHeader({
      startedAt: Date.parse('2026-11-02T10:45:00-06:00'),
      showStamp: false,
      phrases: ['Started 40 s ago', 'step 2 of 4'],
    });

    expect(view.container.querySelector('time')).toBeNull();
    expect(view.container.textContent).toMatch(/Running\s+Started 40 s ago step 2 of 4/);
  });

  test('a status word with a qualifier is one status, drawn once', () => {
    const view = renderHeader({ status: 'Running, checking the result' });

    expect(view.container.querySelectorAll('[data-status-word]')).toHaveLength(1);
    expect(view.container.querySelector('[data-status-word]')?.textContent).toContain(
      'Running, checking the result',
    );
  });

  test('sets a title a person gave as text, not as an identifier', () => {
    const view = renderHeader({ title: 'Look up order 4468', titleIsIdentifier: false });

    const heading = view.getByRole('heading', { level: 1 });
    expect(heading.textContent?.trim()).toBe('Look up order 4468');
    expect(heading.querySelector('code')).toBeNull();
  });

  test('offers the chat, the goal or the schedule, and Run again, each opening in place', async () => {
    const view = renderHeader({
      chat: { href: '/chats/session-1', label: 'Open chat' },
      owner: { href: '/goals/goal-1', label: 'Open goal' },
      runAgain: { href: '/workflows/release-notes/run' },
    });

    expect(view.getByRole('link', { name: 'Open goal' }).getAttribute('href')).toBe(
      '/goals/goal-1',
    );
    const again = view.getByRole('link', { name: 'Run again' });
    expect(again.getAttribute('href')).toBe('/workflows/release-notes/run');
    expect(await fireEvent.click(again, { button: 0, metaKey: true })).toBe(true);
    expect(await fireEvent.click(again, { button: 0 })).toBe(false);
    expect(router.pathname).toContain('/workflows/release-notes/run');
  });

  test('holds Run again with aria-disabled while no provider is connected, and says where to connect one (row 54f)', async () => {
    let started = 0;
    const view = renderHeader({
      runAgain: {
        href: '/chats/new?agent=tool-runner',
        blocked: true,
        onRun: () => (started += 1),
      },
    });

    const again = view.getByRole('button', { name: 'Run again' });
    expect(again.getAttribute('aria-disabled')).toBe('true');
    const connect = view.getByRole('link', { name: 'Connect a provider' });
    expect(connect.getAttribute('href')).toBe('/settings/models');
    expect(again.getAttribute('aria-describedby')).toBe(connect.id);
    // It goes nowhere and starts nothing while it is held.
    await fireEvent.click(again);
    expect(started).toBe(0);
    expect(view.queryByRole('link', { name: 'Run again' })).toBeNull();
  });

  test('starts the schedule’s run from Run again when it has no page to open (row 55j)', async () => {
    let started = 0;
    const view = renderHeader({ runAgain: { onRun: () => (started += 1) } });

    await fireEvent.click(view.getByRole('button', { name: 'Run again' }));

    expect(started).toBe(1);
    expect(view.queryByRole('link', { name: 'Connect a provider' })).toBeNull();
  });

  test('offers neither Run again nor a second link to a run that has none', () => {
    const view = renderHeader();

    expect(view.queryByRole('link', { name: 'Run again' })).toBeNull();
    expect(view.queryByRole('link', { name: 'Open goal' })).toBeNull();
    expect(view.queryByRole('link', { name: 'Open schedule' })).toBeNull();
  });

  test('says "Run" when nothing names what ran, and shows no status', () => {
    const view = renderHeader({ title: undefined, status: undefined });

    expect(view.getByRole('heading', { level: 1, name: 'Run' })).not.toBeNull();
    expect(view.container.querySelector('[data-status-word]')).toBeNull();
  });

  test('Open chat opens in place, and a modified click is the browser’s', async () => {
    const view = renderHeader({ chat: { href: '/chats/session-1', label: 'Open chat' } });

    const link = view.getByRole('link', { name: 'Open chat' });
    expect(await fireEvent.click(link, { button: 0, metaKey: true })).toBe(true);
    expect(await fireEvent.click(link, { button: 0 })).toBe(false);
    expect(router.pathname).toContain('session-1');
  });

  test('a failed run of a workflow file offers Retry from this step first, with the words beside the buttons (COR-2424, row 54z)', async () => {
    let retried = 0;
    const view = renderHeader({
      status: 'Failed',
      retry: { onRetry: () => (retried += 1) },
      runAgain: { href: '/workflows/release-notes/start' },
      besideButtons:
        'Retry from this step runs on 1.2.0, like this run. Run again runs on 1.3.0, the current version.',
    });

    // Retry from this step comes before Run again, which is a link to set up another run.
    const retry = view.getByRole('button', { name: 'Retry from this step' });
    const again = view.getByRole('link', { name: 'Run again' });
    expect(retry.compareDocumentPosition(again) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(view.container.querySelector('[data-run-beside]')?.textContent).toBe(
      'Retry from this step runs on 1.2.0, like this run. Run again runs on 1.3.0, the current version.',
    );
    // The words sit under the status line, on the title's edge, and describe both buttons.
    const words = view.container.querySelector('[data-run-beside]');
    expect(view.container.querySelector('.cinder-page-header__description')?.contains(words)).toBe(
      true,
    );
    expect(view.container.querySelector('.cinder-page-header__actions-note')).toBeNull();
    expect(retry.getAttribute('aria-describedby')).toBe(words?.id ?? 'missing');
    expect(again.getAttribute('aria-describedby')).toBe(words?.id ?? 'missing');
    await fireEvent.click(view.getByRole('button', { name: 'Retry from this step' }));
    expect(retried).toBe(1);
  });

  test('holds Retry from this step for a caller the scope gate refuses', () => {
    const view = renderHeader({
      status: 'Failed',
      retry: { onRetry: () => {}, gate: { disabled: true, title: 'Requires workflows:write' } },
    });
    const retry = view.getByRole('button', { name: 'Retry from this step' });
    expect(retry.hasAttribute('disabled') || retry.getAttribute('aria-disabled') === 'true').toBe(
      true,
    );
  });

  test('leaves Cancel run out of the header while the docked message bar holds it (rows 06b, 54l)', () => {
    const view = renderHeader({
      task: taskFixture({ id: 'run-1', status: 'working' }),
      cancelInHeader: false,
    });
    expect(view.queryByRole('button', { name: 'Cancel run' })).toBeNull();
    expect(view.getByRole('button', { name: 'More actions' })).not.toBeNull();
  });

  test('draws More actions square at the size of the buttons beside it (COR-2489 design round)', () => {
    const view = renderHeader({ task: taskFixture({ id: 'run-1', status: 'completed' }) });
    const more = view.getByRole('button', { name: 'More actions' });
    expect(more.hasAttribute('data-cinder-icon-only')).toBe(true);
    expect(more.hasAttribute('data-cinder-compact')).toBe(true);
    expect(more.classList.contains('button-size-extra-small')).toBe(true);
  });

  test('a task offers Cancel run beside More, and the engine’s own cancel is not offered twice', async () => {
    const view = renderHeader({
      task: taskFixture({ id: 'run-1', status: 'working' }),
      engineStatus: 'running',
      onAction: () => {},
    });

    expect(view.getByRole('button', { name: 'Cancel run' })).not.toBeNull();
    await openMenu(view);
    expect(view.queryByRole('menuitem', { name: 'Cancel' })).toBeNull();
    expect(view.getByRole('menuitem', { name: 'Suspend' })).not.toBeNull();
    expect(view.getByRole('menuitem', { name: 'Force timeout' })).not.toBeNull();
  });

  test('a run only the engine holds can offer Cancel run as a button, and then More does not offer it again (56g)', async () => {
    const withButton = renderHeader({
      status: 'Waiting',
      engineStatus: 'running',
      cancelRun: true,
      onAction: () => {},
    });

    expect(withButton.getByRole('button', { name: 'Cancel run' })).not.toBeNull();
    await openMenu(withButton);
    expect(withButton.queryByRole('menuitem', { name: 'Cancel' })).toBeNull();
  });

  test('Cancel run, as a button of the engine’s run, asks first, and confirming sends it once', async () => {
    const actions: WorkflowContextualAction[] = [];
    const view = renderHeader({
      status: 'Waiting',
      engineStatus: 'running',
      cancelRun: true,
      onAction: (a: WorkflowContextualAction) => actions.push(a),
    });

    await fireEvent.click(view.getByRole('button', { name: 'Cancel run' }));
    expect(actions).toEqual([]);
    await fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(actions).toEqual(['cancel']);
  });

  test('Cancel run is not a button of its own unless the page asks for it', () => {
    const view = renderHeader({ engineStatus: 'running', onAction: () => {} });

    expect(view.queryByRole('button', { name: 'Cancel run' })).toBeNull();
  });

  test('a running run offers cancel, suspend and force timeout; a suspended one offers resume', async () => {
    const running = renderHeader({ engineStatus: 'running', onAction: () => {} });
    await openMenu(running);
    expect(running.getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual([
      'Copy run ID',
      'Cancel',
      'Suspend',
      'Force timeout',
    ]);
    cleanup();

    const suspended = renderHeader({ engineStatus: 'suspended', onAction: () => {} });
    await openMenu(suspended);
    expect(suspended.getByRole('menuitem', { name: 'Resume' })).not.toBeNull();
  });

  test('cancel asks first, and confirming sends it once', async () => {
    const actions: WorkflowContextualAction[] = [];
    const view = renderHeader({
      engineStatus: 'running',
      onAction: (a: WorkflowContextualAction) => actions.push(a),
    });

    await openMenu(view);
    await fireEvent.click(view.getByRole('menuitem', { name: 'Cancel' }));
    expect(actions).toEqual([]);
    expect(view.getByRole('dialog')).not.toBeNull();

    await fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(actions).toEqual(['cancel']);
  });

  test('a run in a step asks Cancel with the step, what is kept and what will not run (54q)', async () => {
    const view = renderHeader({
      engineStatus: 'running',
      cancelRun: true,
      cancelDescription: RUN_DETAIL_COPY.instance.cancelOnStep('Release notes', 2, 4),
      onAction: () => {},
    });

    await fireEvent.click(view.getByRole('button', { name: 'Cancel run' }));
    expect(
      within(view.getByRole('dialog')).getByText(/Release notes is on step 2 of 4/).textContent,
    ).toBe(
      'Release notes is on step 2 of 4. Canceling stops it now. Step 1’s result is kept; steps 3 and 4 won’t run.',
    );
    expect(RUN_DETAIL_COPY.instance.cancelOnStep('Notes', 1, 2)).toBe(
      'Notes is on step 1 of 2. Canceling stops it now. No step has a result to keep yet; step 2 won’t run.',
    );
    expect(RUN_DETAIL_COPY.instance.cancelOnStep('Notes', 4, 4)).toBe(
      'Notes is on step 4 of 4. Canceling stops it now. The results of steps 1 to 3 are kept.',
    );
  });

  test('keeping the run leaves the confirmation without sending anything', async () => {
    const actions: WorkflowContextualAction[] = [];
    const view = renderHeader({
      engineStatus: 'running',
      onAction: (a: WorkflowContextualAction) => actions.push(a),
    });

    await openMenu(view);
    await fireEvent.click(view.getByRole('menuitem', { name: 'Force timeout' }));
    await fireEvent.click(
      within(view.getByRole('dialog')).getByRole('button', { name: 'Keep it' }),
    );

    expect(actions).toEqual([]);
    expect(view.queryByRole('dialog')).toBeNull();
  });

  test('suspend is sent without asking', async () => {
    const actions: WorkflowContextualAction[] = [];
    const view = renderHeader({
      engineStatus: 'running',
      onAction: (a: WorkflowContextualAction) => actions.push(a),
    });

    await openMenu(view);
    await fireEvent.click(view.getByRole('menuitem', { name: 'Suspend' }));

    expect(actions).toEqual(['suspend']);
  });

  test('another action pending disables the rest, and a caller without workflows:write cannot send any', async () => {
    const pending = renderHeader({
      engineStatus: 'running',
      pendingAction: 'suspend',
      onAction: () => {},
    });
    await openMenu(pending);
    expect(pending.getByRole('menuitem', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
    expect(
      pending.getByRole('menuitem', { name: 'Suspend' }).getAttribute('aria-disabled'),
    ).not.toBe('true');
    cleanup();

    const denied = renderHeader({
      engineStatus: 'running',
      onAction: () => {},
      actionGate: { disabled: true, title: 'Requires workflows:write' },
    });
    await openMenu(denied);
    expect(denied.getByRole('menuitem', { name: 'Suspend' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
  });

  test('Restart is offered for a run that is over, once a handler is wired, and calls it', async () => {
    let restarts = 0;
    const view = renderHeader({
      engineStatus: 'failed',
      onAction: () => {},
      onRestart: () => (restarts += 1),
    });

    await openMenu(view);
    await fireEvent.click(view.getByRole('menuitem', { name: 'Restart' }));
    expect(restarts).toBe(1);
    cleanup();

    const running = renderHeader({
      engineStatus: 'running',
      onAction: () => {},
      onRestart: () => {},
    });
    await openMenu(running);
    expect(running.queryByRole('menuitem', { name: 'Restart' })).toBeNull();
    cleanup();

    const unwired = renderHeader({ engineStatus: 'failed', onAction: () => {} });
    await openMenu(unwired);
    expect(unwired.queryByRole('menuitem', { name: 'Restart' })).toBeNull();
  });

  describe('Copy run ID, through the Cinder clipboard helper', () => {
    async function copyRunId() {
      const toasts = render(ToastHost);
      const view = renderHeader();
      await openMenu(view);
      await fireEvent.click(view.getByRole('menuitem', { name: 'Copy run ID' }));
      return toasts;
    }

    test('says the ID is copied when the native write succeeds, without the fallback', async () => {
      const clipboard = stubClipboard({ native: 'accepts', legacy: 'unused' });
      const toasts = await copyRunId();

      expect(clipboard.nativeWrites).toEqual(['run-1']);
      expect(clipboard.legacyCopies).toEqual([]);
      expect(await toasts.findByText('Run ID copied')).not.toBeNull();
    });

    test('says the ID is copied when the native write rejects and the fallback succeeds', async () => {
      const clipboard = stubClipboard({ native: 'rejects', legacy: 'succeeds' });
      const toasts = await copyRunId();

      expect(clipboard.nativeWrites).toEqual(['run-1']);
      expect(clipboard.legacyCopies).toEqual(['run-1']);
      expect(await toasts.findByText('Run ID copied')).not.toBeNull();
      expect(toasts.queryByText(/The run ID was not copied/)).toBeNull();
    });

    test('says the ID is copied when the clipboard API is unavailable and the fallback succeeds', async () => {
      const clipboard = stubClipboard({ native: 'unavailable', legacy: 'succeeds' });
      const toasts = await copyRunId();

      expect(clipboard.legacyCopies).toEqual(['run-1']);
      expect(await toasts.findByText('Run ID copied')).not.toBeNull();
    });

    test.each([
      ['rejects', 'returns-false'],
      ['rejects', 'throws'],
      ['unavailable', 'returns-false'],
    ] as const)(
      'says the ID was not copied when the native write %s and the fallback %s',
      async (native, legacy) => {
        const clipboard = stubClipboard({ native, legacy });
        const toasts = await copyRunId();

        expect(await toasts.findByText(/The run ID was not copied\.$/)).not.toBeNull();
        expect(clipboard.legacyCopies).toEqual(['run-1']);
        expect(toasts.queryByText('Run ID copied')).toBeNull();
      },
    );
  });

  test('names the workflow as the heading and keeps its run identifier in Copy run ID', async () => {
    const clipboard = stubClipboard({ native: 'accepts', legacy: 'unused' });
    const toasts = render(ToastHost);
    const view = renderHeader({ title: 'Release notes', titleIsIdentifier: false });
    const heading = view.getByRole('heading', { level: 1, name: 'Release notes' });
    expect(heading.textContent?.trim()).toBe('Release notes');
    expect(heading.querySelector('code')).toBeNull();

    await openMenu(view);
    await fireEvent.click(view.getByRole('menuitem', { name: 'Copy run ID' }));

    expect(clipboard.nativeWrites).toEqual(['run-1']);
    expect(await toasts.findByText('Run ID copied')).not.toBeNull();
  });
});
