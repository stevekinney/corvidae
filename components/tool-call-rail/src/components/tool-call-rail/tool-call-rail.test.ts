/// <reference lib="dom" />
import { afterEach, describe, expect, jest, mock, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup, waitFor } = await import('@testing-library/svelte');
const { createRawSnippet, tick } = await import('svelte');
const { default: ToolCallRail } = await import('./tool-call-rail.svelte');

type Call = import('./tool-call-rail.types.ts').ToolCallRailCall;

const cssText = await Bun.file(new URL('./tool-call-rail.css', import.meta.url)).text();

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const done = (id: string, name = 'Lookup order', input = id): Call => ({
  id,
  name,
  input,
  result: 'ok',
  duration: '0.2s',
  status: 'done',
});

const turn = (count: number): Call[] =>
  Array.from({ length: count }, (_, index) =>
    done(`call-${index}`, 'Lookup order', `${4400 + index}`),
  );

const text = (element: Element | null): string =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
const rows = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('[data-cinder-tool-call-row]'),
];
const summary = (container: HTMLElement): HTMLElement | null =>
  container.querySelector('.cinder-tool-call-rail__summary');

describe('ToolCallRail row count and summary', () => {
  test('one or two calls are plain rows: no summary, no connector flag, no fold', () => {
    for (const count of [1, 2]) {
      const { container, unmount } = render(ToolCallRail, { props: { calls: turn(count) } });
      expect(rows(container)).toHaveLength(count);
      expect(summary(container)).toBeNull();
      expect(container.querySelector('.cinder-tool-call-rail__group')).toBeNull();
      expect(container.querySelector('[data-cinder-plain]')).not.toBeNull();
      unmount();
    }
  });

  test('from three calls the summary reads Used N tools, with no counts or duration when none exist', () => {
    const { container } = render(ToolCallRail, { props: { calls: turn(3) } });
    expect(text(summary(container))).toBe('Used 3 tools');
    expect(rows(container)).toHaveLength(3);
    expect(container.querySelector('[data-cinder-plain]')).toBeNull();
  });

  test('seven calls show every row and eight fold the middle two', () => {
    const seven = render(ToolCallRail, { props: { calls: turn(7) } });
    expect(rows(seven.container)).toHaveLength(7);
    expect(seven.container.querySelector('.cinder-tool-call-rail__group')).toBeNull();
    cleanup();
    const eight = render(ToolCallRail, {
      props: { calls: turn(8), endLabel: 'Run finished, no reply' },
    });
    expect(rows(eight.container)).toHaveLength(6);
    expect(text(eight.container.querySelector('.cinder-tool-call-rail__more'))).toBe('Show 2 more');
    expect(text(summary(eight.container))).toBe('Used 8 tools');
    expect(text(eight.container.querySelector('.cinder-tool-call-rail__group-summary-long'))).toBe(
      '2 done: Lookup order ×2',
    );
    expect(text(eight.container.querySelector('.cinder-tool-call-rail__end'))).toBe(
      'Run finished, no reply',
    );
  });

  test('counts failed and waiting calls with their dots and the turn duration', () => {
    const calls: Call[] = [
      ...turn(27),
      { id: 'mail', name: 'Send email', status: 'failed', failure: 'No reply.' },
      done('a'),
      { id: 'refund', name: 'Issue refund', status: 'waiting' },
    ];
    const { container } = render(ToolCallRail, { props: { calls, duration: '18s' } });
    expect(text(summary(container))).toBe('Used 30 tools 1 failed 1 waiting on you 18s');
    expect(
      container.querySelector('[data-cinder-count="failed"] .cinder-tool-call-rail__count-dot'),
    ).not.toBeNull();
    expect(container.querySelector('[data-cinder-count="waiting"]')).not.toBeNull();
  });

  test('counts expired approvals separately with neutral status words', () => {
    const { container } = render(ToolCallRail, {
      props: { calls: [...turn(2), { id: 'expired', name: 'Issue refund', status: 'expired' }] },
    });
    expect(text(summary(container))).toBe('Used 3 tools 1 expired');
    expect(container.querySelector('[data-cinder-count="expired"]')).not.toBeNull();
    const row = rows(container).find(
      (candidate) => candidate.dataset['cinderToolCallRow'] === 'expired',
    );
    // The neutral Badge after the name says it, so no hidden "Expired:" goes before the name.
    expect(text(row ?? null)).toContain('Issue refund Approval expired');
    expect(text(row ?? null)).not.toContain('Expired:');
    expect(row?.parentElement?.dataset['cinderStatus']).toBe('expired');
  });

  test('a running turn says so far with a spinner and no counts', () => {
    const calls: Call[] = [
      ...turn(11),
      { id: 'now', name: 'Lookup order', input: '4508', duration: '1.2s', status: 'running' },
    ];
    const { container } = render(ToolCallRail, {
      props: { calls, running: true, duration: '18s' },
    });
    const line = container.querySelector('.cinder-tool-call-rail__summary');
    expect(line?.tagName).toBe('P');
    expect(text(line)).toContain('Used 12 tools so far…');
    expect(text(line)).not.toContain('18s');
    expect(line?.querySelector('.cinder-spinner')).not.toBeNull();
    // First 3, the folded 8, then the running call: there is no tail while the turn runs.
    expect(rows(container)).toHaveLength(4);
    expect(text(container.querySelector('.cinder-tool-call-rail__more'))).toBe('Show 8 more');
    expect(text(rows(container)[3] ?? null)).toContain('Running…');
    expect(text(rows(container)[3] ?? null)).toContain('1.2s');
  });
});

describe('ToolCallRail folding', () => {
  const long = (): Call[] => {
    const calls = turn(30);
    calls[27] = {
      id: 'mail',
      name: 'Send email',
      input: 'maya@example.com',
      result: 'SMTP timeout after 10s',
      duration: '10.0s',
      status: 'failed',
      failure: "Mail server didn't reply within 10s.",
    };
    calls[29] = {
      id: 'refund',
      name: 'Issue refund',
      input: '4480',
      status: 'waiting',
      nested: true,
    };
    return calls;
  };

  test('3 + 24 + 3: the failed and waiting calls stay among the last rows', () => {
    const { container } = render(ToolCallRail, { props: { calls: long() } });
    expect(rows(container)).toHaveLength(6);
    expect(text(container.querySelector('.cinder-tool-call-rail__more'))).toBe('Show 24 more');
    expect(text(container.querySelector('.cinder-tool-call-rail__group-summary-short'))).toBe(
      '24 done',
    );
  });

  test('a failure in the middle splits the fold into two groups that count what they hide', () => {
    const calls = turn(30);
    calls[13] = { id: 'mail', name: 'Send email', status: 'failed', failure: 'Down.' };
    const { container } = render(ToolCallRail, { props: { calls } });
    const buttons = [...container.querySelectorAll('.cinder-tool-call-rail__more')].map((button) =>
      text(button),
    );
    expect(buttons).toEqual(['Show 10 more', 'Show 13 more']);
    expect(rows(container).map((row) => row.dataset['cinderToolCallRow'])).toContain('mail');
  });

  test('Show N more opens the group in place and Show fewer folds it again', async () => {
    const { container } = render(ToolCallRail, { props: { calls: long() } });
    await fireEvent.click(
      requiredInstance(container.querySelector('.cinder-tool-call-rail__more'), HTMLElement),
    );
    expect(rows(container)).toHaveLength(30);
    expect(container.querySelector('.cinder-tool-call-rail__more')).toBeNull();
    expect(rows(container).map((row) => row.dataset['cinderToolCallRow'])[3]).toBe('call-3');
    expect(text(summary(container))).toContain('1 failed 1 waiting on you');
    const fewer = requiredInstance(
      container.querySelector('.cinder-tool-call-rail__fewer button'),
      HTMLElement,
    );
    expect(text(fewer)).toBe('Show fewer');
    await fireEvent.click(fewer);
    expect(rows(container)).toHaveLength(6);
    expect(container.querySelector('.cinder-tool-call-rail__fewer')).toBeNull();
  });

  test('closing the summary leaves the failed and waiting calls and no fold', async () => {
    const { container } = render(ToolCallRail, { props: { calls: long() } });
    const toggle = requiredInstance(summary(container), HTMLElement);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(rows(container).map((row) => row.dataset['cinderToolCallRow'])).toEqual([
      'mail',
      'refund',
    ]);
    expect(container.querySelector('.cinder-tool-call-rail__group')).toBeNull();
    expect(container.querySelector('.cinder-tool-call-rail__failure')).not.toBeNull();
    expect(text(toggle)).toContain('Used 30 tools 1 failed 1 waiting on you');
  });

  test('denied calls never fold', () => {
    const calls = turn(12);
    calls[6] = { id: 'no', name: 'Issue refund', status: 'denied', result: 'Denied by you' };
    const { container } = render(ToolCallRail, { props: { calls } });
    expect(rows(container).map((row) => row.dataset['cinderToolCallRow'])).toContain('no');
  });

  test('a finished call marked pinned stays on the rail when the middle folds', () => {
    const calls = turn(12);
    calls[6] = { ...done('panel', 'Propose update'), pinned: true };
    const { container } = render(ToolCallRail, { props: { calls } });
    expect(rows(container).map((row) => row.dataset['cinderToolCallRow'])).toContain('panel');
    cleanup();
    const unpinned = render(ToolCallRail, { props: { calls: turn(12) } });
    expect(rows(unpinned.container).map((row) => row.dataset['cinderToolCallRow'])).not.toContain(
      'call-6',
    );
  });
});

describe('ToolCallRail rows', () => {
  test('a row is one line: the name carries the identifier as a tooltip, then input, result and duration', () => {
    const { container } = render(ToolCallRail, {
      props: {
        calls: [
          {
            id: 'a',
            name: 'Lookup order',
            identifier: 'lookup-order',
            input: '4471',
            result: '$42.00, delivered Mon',
            duration: '0.2s',
            status: 'done',
          },
        ],
      },
    });
    const row = requiredInstance(rows(container)[0], HTMLElement);
    // The identifier is a Cinder tooltip anchored to the row, not a native title nobody can reach.
    expect(row.querySelector('.cinder-tool-call-rail__name')?.hasAttribute('title')).toBe(false);
    expect(text(row.querySelector('.cinder-tool-call-rail__input'))).toBe('4471');
    expect(text(row.querySelector('.cinder-tool-call-rail__result'))).toBe(
      '→ $42.00, delivered Mon',
    );
    expect(text(row.querySelector('.cinder-tool-call-rail__duration'))).toBe('0.2s');
    expect(row.tagName).toBe('DIV');
  });

  test('the input column is as wide as its content, up to its cap, so the result keeps the rest', () => {
    // A fixed 7.25rem slot held "4471" and cut "$42.00, delivered Mon" to "$42.00, delive…". The
    // measured width is capped at 15rem, not 7.25rem, so "carrier Parcelly, damaged" fits whole.
    const row = cssText.match(/\n {2}\.cinder-tool-call-rail__row \{[^}]*\}/)?.[0] ?? '';
    // One width for the whole rail, measured from its widest input (a per-row fit-content gave each
    // row its own edge): the rail root carries it, the cap is the fallback and the ceiling.
    expect(row.replace(/\s+/g, ' ')).toContain(
      'var( --cinder-tool-call-rail-input-width, min(var(--_cinder-tool-call-rail-input-fit, 7.25rem), 15rem) ) ) minmax(0, 1fr)',
    );
  });

  test('each status draws its own marker and words', () => {
    const calls: Call[] = [
      { id: 'run', name: 'A', input: '1', status: 'running', duration: '1.2s' },
      { id: 'wait', name: 'B', input: '2', status: 'waiting' },
      { id: 'deny', name: 'C', input: '3', status: 'denied', result: 'Denied by you' },
      { id: 'fail', name: 'D', input: '4', status: 'failed', result: 'Boom' },
      { id: 'ok', name: 'E', input: '5', status: 'approved', decision: 'Approved by you 10:33 AM' },
    ];
    const { container } = render(ToolCallRail, { props: { calls } });
    const byId = (id: string): HTMLElement =>
      requiredInstance(container.querySelector(`[data-cinder-tool-call-row="${id}"]`), HTMLElement);
    // Timeline draws the marker in the entry's own column, beside the row.
    const markerOf = (id: string): HTMLElement =>
      requiredInstance(byId(id).closest('li'), HTMLElement);
    expect(
      markerOf('run').querySelector('.cinder-timeline-item__marker .cinder-spinner'),
    ).not.toBeNull();
    expect(text(byId('run').querySelector('.cinder-tool-call-rail__result'))).toBe('Running…');
    // COR-2438: waiting is a warning Badge right after the name, never words in the result column.
    expect(byId('wait').querySelector('.cinder-tool-call-rail__result')).toBeNull();
    const badge = byId('wait').querySelector('.cinder-tool-call-rail__name > .cinder-badge');
    expect(text(badge)).toBe('Waiting on you');
    expect(badge?.getAttribute('data-cinder-variant')).toBe('warning');
    expect(
      byId('wait').querySelector('.cinder-tool-call-rail__name-text')?.nextElementSibling,
    ).toBe(badge);
    expect(text(byId('wait').querySelector('.cinder-tool-call-rail__name-text'))).toBe('B');
    expect(text(byId('deny').querySelector('.cinder-tool-call-rail__result'))).toBe(
      'Denied by you',
    );
    expect(markerOf('deny').querySelector('.lucide-ban')).not.toBeNull();
    expect(text(byId('fail').querySelector('.cinder-tool-call-rail__name'))).toBe('Failed: D');
    expect(text(byId('fail').querySelector('.cinder-tool-call-rail__result'))).toBe('→ Boom');
    expect(markerOf('ok').querySelector('[data-cinder-status="approved"]')).not.toBeNull();
    // A decision is the person's words, so it has no arrow.
    expect(text(byId('ok').querySelector('.cinder-tool-call-rail__result'))).toBe(
      'Approved by you 10:33 AM',
    );
  });

  // COR-2438: an approval nothing waits on any more read as plain words floating mid-row.
  test('an approval that no longer waits is a neutral Badge right after the name, with its words', () => {
    const calls: Call[] = [
      { id: 'lapsed', name: 'Discover agents', status: 'expired', result: 'No longer waiting' },
      { id: 'expired', name: 'Issue refund', status: 'expired' },
    ];
    const { container } = render(ToolCallRail, { props: { calls } });
    for (const [id, words] of [
      ['lapsed', 'No longer waiting'],
      ['expired', 'Approval expired'],
    ] as const) {
      const row = requiredInstance(
        container.querySelector(`[data-cinder-tool-call-row="${id}"]`),
        HTMLElement,
      );
      expect(row.querySelector('.cinder-tool-call-rail__result')).toBeNull();
      const badge = row.querySelector('.cinder-tool-call-rail__name > .cinder-badge');
      expect(text(badge)).toBe(words);
      expect(badge?.getAttribute('data-cinder-variant')).toBe('neutral');
      expect(row.querySelector('.cinder-tool-call-rail__name-text')?.nextElementSibling).toBe(
        badge,
      );
      expect(text(row.querySelector('.cinder-tool-call-rail__name-text'))).not.toContain('Expired');
    }
  });

  test('a failed call has one danger line with the quiet links for the handlers given', async () => {
    const onSelect = mock((_id: string) => undefined);
    const onRetry = mock((_id: string) => undefined);
    const onCopyInput = mock((_id: string) => undefined);
    const calls: Call[] = [
      ...turn(2),
      { id: 'mail', name: 'Send email', status: 'failed', failure: "Mail server didn't reply." },
    ];
    const { container } = render(ToolCallRail, {
      props: { calls, onSelect, onRetry, onCopyInput },
    });
    const failure = requiredInstance(
      container.querySelector('.cinder-tool-call-rail__failure'),
      HTMLElement,
    );
    expect(text(failure)).toBe(
      "Mail server didn't reply. Step 3 of 3 Details Starts a new request for this step. Ask the agent to retry Copy input",
    );
    const links = [...failure.querySelectorAll<HTMLElement>('button')];
    await fireEvent.click(requiredInstance(links[0], HTMLElement));
    await fireEvent.click(requiredInstance(links[1], HTMLElement));
    await fireEvent.click(requiredInstance(links[2], HTMLElement));
    expect(onSelect).toHaveBeenCalledWith('mail');
    expect(onRetry).toHaveBeenCalledWith('mail');
    expect(onCopyInput).toHaveBeenCalledWith('mail');
  });

  test('an approved call without a decision shows what came back after an arrow', () => {
    const { container } = render(ToolCallRail, {
      props: {
        calls: [
          { id: 'wf', name: 'Create workflow', status: 'approved', result: 'Morning briefing' },
        ],
      },
    });

    expect(text(container.querySelector('.cinder-tool-call-rail__result'))).toBe(
      '→ Morning briefing',
    );
  });

  test('the failed call stacks its links beneath the danger text', () => {
    expect(cssText).toMatch(
      /\.cinder-tool-call-rail__failure \{[^}]*flex-direction: column;[^}]*\}/,
    );
  });

  test('a row shows the identifier in a Cinder tooltip on hover and on focus', async () => {
    const { container } = render(ToolCallRail, {
      props: {
        calls: [
          { id: 'a', name: 'Lookup order', identifier: 'lookup-order', status: 'done' },
          { id: 'b', name: 'Check inventory', status: 'done' },
        ],
        onSelect: () => undefined,
      },
    });
    const [first, second] = rows(container).map((row) => requiredInstance(row, HTMLElement));
    // The row is described by its own tooltip, so the identifier reaches assistive technology too.
    const describedBy = (row: HTMLElement): string | null | undefined =>
      document.getElementById(row.getAttribute('aria-describedby') ?? '')?.textContent;

    await waitFor(() =>
      expect(describedBy(requiredInstance(first, HTMLElement))).toBe('lookup-order'),
    );
    // A row with no identifier has nothing new to say: a tooltip would only repeat the name on the row.
    expect(requiredInstance(second, HTMLElement).hasAttribute('aria-describedby')).toBe(false);
    expect(
      Array.from(document.querySelectorAll('[role="tooltip"]')).map((node) => node.textContent),
    ).toEqual(['lookup-order']);

    const tooltip = (row: HTMLElement): HTMLElement | null =>
      document.getElementById(row.getAttribute('aria-describedby') ?? '');
    expect(tooltip(requiredInstance(first, HTMLElement))?.hasAttribute('data-cinder-visible')).toBe(
      false,
    );
    await fireEvent.focusIn(requiredInstance(first, HTMLElement));
    await waitFor(() =>
      expect(
        tooltip(requiredInstance(first, HTMLElement))?.hasAttribute('data-cinder-visible'),
      ).toBe(true),
    );
  });

  // COR-2646: a host that rebuilds its calls on a clock (Interborough's 100ms tick while a call runs or
  // an approval is live) hands the rail new call objects with the same ids. Each one re-ran the row's
  // attachment, which cleared and re-set the row in the tooltip's `triggerRef`: the cleared ref hid an
  // open tooltip and cancelled a pending show, and the rebind restarted the 100ms delay, so a focused
  // row whose calls updated faster than that delay never showed its tooltip.
  const identifiedCalls = (): Call[] => [
    { id: 'a', name: 'Lookup order', identifier: 'lookup-order', status: 'done' },
    { id: 'b', name: 'Check inventory', status: 'done' },
  ];
  const rowTooltip = (row: HTMLElement): HTMLElement | null =>
    document.getElementById(row.getAttribute('aria-describedby') ?? '');

  test('a focused row keeps its description and open tooltip when the calls are rebuilt with the same ids', async () => {
    const view = render(ToolCallRail, {
      props: { calls: identifiedCalls(), onSelect: () => undefined },
    });
    const row = requiredInstance(rows(view.container)[0], HTMLElement);
    await waitFor(() => expect(rowTooltip(row)?.textContent).toBe('lookup-order'));
    row.focus();
    expect(document.activeElement).toBe(row);
    await waitFor(() => expect(rowTooltip(row)?.hasAttribute('data-cinder-visible')).toBe(true));
    // Every write to the row's description: a rebind drops `aria-describedby` and adds it back.
    const descriptionWrites: string[] = [];
    const setAttribute = row.setAttribute.bind(row);
    const removeAttribute = row.removeAttribute.bind(row);
    row.setAttribute = (name: string, value: string) => {
      if (name === 'aria-describedby') descriptionWrites.push(`set ${value}`);
      setAttribute(name, value);
    };
    row.removeAttribute = (name: string) => {
      if (name === 'aria-describedby') descriptionWrites.push('remove');
      removeAttribute(name);
    };

    await view.rerender({ calls: identifiedCalls(), onSelect: () => undefined });
    await tick();

    expect(descriptionWrites).toEqual([]);
    expect(document.activeElement).toBe(row);
    // A hidden tooltip keeps `data-cinder-visible` through its exit transition, so the open session
    // is the panel that is visible and not closing.
    expect(rowTooltip(row)?.hasAttribute('data-cinder-visible')).toBe(true);
    expect(rowTooltip(row)?.hasAttribute('data-cinder-closing')).toBe(false);
  });

  test('a focused row shows its tooltip while the calls are rebuilt faster than the show delay', async () => {
    const view = render(ToolCallRail, {
      props: { calls: identifiedCalls(), onSelect: () => undefined },
    });
    const row = requiredInstance(rows(view.container)[0], HTMLElement);
    await waitFor(() => expect(rowTooltip(row)?.textContent).toBe('lookup-order'));
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    const realSetInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    jest.useFakeTimers();
    try {
      row.focus();
      // Ten rebuilds, 60ms apart: each lands inside the 100ms show delay the one before restarted.
      for (let rebuild = 0; rebuild < 10; rebuild += 1) {
        jest.advanceTimersByTime(60);
        await view.rerender({ calls: identifiedCalls(), onSelect: () => undefined });
        await tick();
      }
    } finally {
      jest.useRealTimers();
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
    }

    expect(document.activeElement).toBe(row);
    expect(rowTooltip(row)?.hasAttribute('data-cinder-visible')).toBe(true);
  });

  test('a row that cannot be chosen still takes focus so its tooltip is reachable', () => {
    const { container } = render(ToolCallRail, { props: { calls: turn(3) } });

    expect(rows(container).map((row) => row.getAttribute('tabindex'))).toEqual(['0', '0', '0']);
  });

  test('the retry and copy links only show when their handlers are set', () => {
    const calls: Call[] = [{ id: 'mail', name: 'Send email', status: 'failed', failure: 'Down.' }];
    const { container } = render(ToolCallRail, { props: { calls } });
    expect(container.querySelectorAll('.cinder-tool-call-rail__failure button')).toHaveLength(0);
  });

  test('a stored failure exposes its ordinal, wrapped diagnostic and real Copy error control', () => {
    const calls: Call[] = [
      done('first'),
      {
        id: 'mail',
        name: 'Send email',
        status: 'failed',
        failure: 'The mail server did not answer.',
        diagnostic: 'timeout: GET /mail/send timed out after 10000 ms',
      },
    ];
    const { container, getByRole } = render(ToolCallRail, { props: { calls } });
    const failure = container.querySelector('.cinder-tool-call-rail__failure')!;
    expect(text(failure.querySelector('.cinder-tool-call-rail__failure-step'))).toBe('Step 2 of 2');
    expect(text(failure.querySelector('.cinder-tool-call-rail__failure-diagnostic'))).toBe(
      'timeout: GET /mail/send timed out after 10000 ms',
    );
    expect(getByRole('button', { name: 'Copy error' })).not.toBeNull();
  });

  test('rows are buttons only with onSelect, and the selected row is pressed', async () => {
    const onSelect = mock((_id: string) => undefined);
    const { container } = render(ToolCallRail, {
      props: { calls: turn(3), onSelect, selectedId: 'call-1' },
    });
    const buttons = rows(container);
    expect(buttons.map((row) => row.tagName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON']);
    expect(buttons.map((row) => row.getAttribute('aria-pressed'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(
      container.querySelector('li .cinder-tool-call-rail__item[data-cinder-selected]'),
    ).not.toBeNull();
    await fireEvent.click(requiredInstance(buttons[2], HTMLElement));
    expect(onSelect).toHaveBeenCalledWith('call-2');
  });

  test('focusCall moves focus to the row of that call', async () => {
    const { container, component } = render(ToolCallRail, {
      props: { calls: turn(3), onSelect: () => undefined },
    });
    (component as unknown as { focusCall: (id: string) => void }).focusCall('call-2');
    await tick();
    expect(document.activeElement).toBe(rows(container)[2] ?? null);
  });

  // COR-2438: the approval under a row first started at the content edge, then bled as the row's
  // tint does, 6px outside the column at each end; it starts at the marker's edge and ends at the
  // rail's, the column the messages and the composer keep.
  test('nested content starts at the marker column and ends with the rail, without the row’s tint bleed', () => {
    const rule = (selector: string) =>
      cssText.match(new RegExp(`\\n  ${selector}\\s*\\{[^}]*\\}`))?.[0] ?? '';
    const row = rule('\\.cinder-tool-call-rail__row').replaceAll(/\s+/g, ' ');
    const nested = rule('\\.cinder-tool-call-rail__nested').replaceAll(/\s+/g, ' ');
    // The row's box bleeds for its tint and pads it back, so its marker sits at the column's edge.
    expect(row).toContain(
      'padding: 0 var(--_cinder-tool-call-rail-bleed) 0 calc(var(--_cinder-tool-call-rail-indent) + var(--_cinder-tool-call-rail-bleed))',
    );
    expect(nested).toContain(
      'margin: var(--cinder-space-1) 0 var(--cinder-space-1) calc(-1 * var(--_cinder-tool-call-rail-indent))',
    );
    expect(nested).not.toContain('--_cinder-tool-call-rail-bleed');
  });

  test('nested content draws under the rows that ask for it, whatever their status', () => {
    const children = createRawSnippet((call: () => Call) => ({
      render: () => `<div data-testid="nested">${call().id}</div>`,
    }));
    const calls: Call[] = [
      { ...done('plain'), nested: false },
      { ...done('approved-one'), nested: true },
      { id: 'waiting-one', name: 'Issue refund', status: 'waiting', nested: true },
    ];
    const { container } = render(ToolCallRail, { props: { calls, children } });
    const nested = [...container.querySelectorAll('[data-testid="nested"]')].map((item) =>
      text(item),
    );
    expect(nested).toEqual(['approved-one', 'waiting-one']);
    expect(container.querySelectorAll('.cinder-tool-call-rail__nested')).toHaveLength(2);
  });

  test("the footnote and the labels are the caller's words", () => {
    const { container } = render(ToolCallRail, {
      props: {
        calls: turn(8),
        footnote: 'Counts reflect this turn only.',
        labels: {
          used: (count: number) => `Utilisé ${count} outils`,
          showMore: (count: number) => `Afficher ${count} de plus`,
          folded: (count: number) => `${count} terminés`,
        },
      },
    });
    expect(text(container.querySelector('.cinder-tool-call-rail__footnote'))).toBe(
      'Counts reflect this turn only.',
    );
    expect(text(summary(container))).toBe('Utilisé 8 outils');
    expect(text(container.querySelector('.cinder-tool-call-rail__more'))).toBe(
      'Afficher 2 de plus',
    );
  });

  test('the rail is a labelled region around an ordered list', () => {
    const { container } = render(ToolCallRail, { props: { calls: turn(3), label: 'Turn tools' } });
    const region = requiredInstance(container.querySelector('section'), HTMLElement);
    expect(region.getAttribute('aria-label')).toBe('Turn tools');
    expect(container.querySelector('ol')?.id).toBe(
      summary(container)?.getAttribute('aria-controls') ?? 'none',
    );
  });
});

describe('ToolCallRail on Timeline', () => {
  test('the rows are entries of the rows variant, so Timeline draws the marker column', () => {
    const { container } = render(ToolCallRail, { props: { calls: turn(4) } });

    const list = requiredInstance(container.querySelector('ol'), HTMLOListElement);
    expect(list.classList.contains('cinder-timeline')).toBe(true);
    expect(list.getAttribute('data-cinder-variant')).toBe('rows');
    const items = [...list.querySelectorAll(':scope > li.cinder-timeline-item')];
    expect(items.length).toBe(4);
    for (const item of items) {
      expect(
        item.querySelector(':scope > .cinder-timeline-item__event > .cinder-timeline-item__marker'),
      ).not.toBeNull();
    }
    // Four calls on a rail: the connector joins every marker and ends at the last.
    expect(items.map((item) => item.getAttribute('data-cinder-connector-after'))).toEqual([
      'visible',
      'visible',
      'visible',
      'hidden',
    ]);
  });

  test('a folded group is one Timeline entry with its own marker', () => {
    const { container } = render(ToolCallRail, { props: { calls: turn(12) } });

    const group = requiredInstance(
      container.querySelector('.cinder-tool-call-rail__group'),
      HTMLElement,
    );
    const item = requiredInstance(group.closest('li.cinder-timeline-item'), HTMLElement);
    expect(item.querySelector('.cinder-timeline-item__marker [data-cinder-faint]')).not.toBeNull();
  });

  test('the rail draws no marker column or connector of its own', () => {
    expect(cssText).toContain("@import '@lostgradient/timeline/components/timeline/timeline.css';");
    expect(cssText).not.toContain('.cinder-tool-call-rail__list::before');
    expect(cssText).not.toMatch(/\.cinder-tool-call-rail__marker \{[^}]*grid-column/);
  });

  test('a narrow container moves the marker down to the first line and drops the connector', () => {
    const narrow =
      /@container cinder-tool-call-rail \(max-width: 28rem\) \{(.*)\n {2}\}\n/s.exec(
        cssText,
      )?.[1] ?? '';
    expect(narrow).toMatch(
      /--cinder-timeline-row-marker-offset:\s*calc\([^;]*var\(--_cinder-tool-call-rail-marker-size\) \/ 2/,
    );
    expect(narrow).toMatch(/--cinder-timeline-row-gap:\s*0px/);
    expect(narrow).toMatch(/\.cinder-timeline-item__event::before[^{]*\{[^}]*display:\s*none/s);
  });
});

describe('ToolCallRail styles', () => {
  test('a narrow container gives each row two lines and drops the duration', () => {
    expect(cssText).toContain('@container cinder-tool-call-rail (max-width: 28rem)');
    expect(cssText).toContain('grid-row: 2');
    expect(cssText).toContain('.cinder-tool-call-rail__summary-duration');
  });

  test('compact rows and the disclosure use non-layout hit targets', () => {
    expect(cssText).toMatch(
      /button\.cinder-tool-call-rail__summary::before \{[^}]*position: absolute;[^}]*1\.5rem/s,
    );
    expect(cssText).toMatch(
      /\.cinder-tool-call-rail__row \{[^}]*min-block-size: 2\.75rem;[^}]*padding-block: var\(--cinder-space-0-5\)/s,
    );
    expect(cssText).toMatch(
      /\.cinder-tool-call-rail__row::before \{[^}]*position: absolute;[^}]*--cinder-touch-target-min/s,
    );
  });

  test('red and amber words use the status text tokens, never a fill', () => {
    expect(cssText).toContain('var(--cinder-status-danger-text)');
    expect(cssText).toContain('var(--cinder-status-warning-text)');
    expect(cssText).not.toContain('color: var(--cinder-status-danger-solid)');
    expect(cssText).not.toContain('color: var(--cinder-status-warning-solid)');
  });

  test('the selected row keeps the shared quiet focus ring', () => {
    expect(cssText).toContain('[data-cinder-selected] > .cinder-tool-call-rail__row');
    expect(cssText).toContain('var(--_cinder-focus-ring-shadow)');
  });
  test('an interrupted call shows its own words in danger text with a glyph, never a dot, and never folds', () => {
    const calls = turn(12);
    calls[6] = {
      id: 'cut',
      name: 'Issue refund',
      input: '4471',
      status: 'interrupted',
      result: 'Interrupted, may have run',
      duration: '1.2s',
    };
    const { container } = render(ToolCallRail, { props: { calls } });
    expect(rows(container).map((row) => row.dataset['cinderToolCallRow'])).toContain('cut');
    const item = container.querySelector(
      '.cinder-tool-call-rail__item[data-cinder-status="interrupted"]',
    );
    expect(item).not.toBeNull();
    // The marker is the timeline's, beside the row: a glyph, never the dot.
    const marker = container.querySelector(
      '.cinder-tool-call-rail__marker[data-cinder-status="interrupted"]',
    );
    expect(marker?.querySelector('.cinder-tool-call-rail__dot')).toBeNull();
    expect(marker?.querySelector('.cinder-tool-call-rail__glyph')).not.toBeNull();
    const result = item?.querySelector('.cinder-tool-call-rail__result');
    // No arrow: an interrupted call has no answer to point at.
    expect(result?.textContent?.trim()).toBe('Interrupted, may have run');
    expect(item?.querySelector('.cinder-sr-only')?.textContent).toContain('Interrupted');
  });

  test('an interrupted call without words reads Interrupted', () => {
    const { container } = render(ToolCallRail, {
      props: { calls: [{ id: 'cut', name: 'Lookup order', status: 'interrupted' }] },
    });
    expect(container.querySelector('.cinder-tool-call-rail__result')?.textContent?.trim()).toBe(
      'Interrupted',
    );
  });
});

describe('ToolCallRail linked results', () => {
  const created: Call = {
    id: 'create',
    name: 'Create workflow',
    input: 'Morning briefing',
    result: 'Morning briefing',
    resultHref: '/workflows/morning-briefing',
    duration: '0.8s',
    status: 'done',
  };

  test('a done call with an address shows its arrow and words as one link', () => {
    const { container } = render(ToolCallRail, { props: { calls: [created] } });
    const link = container.querySelector<HTMLAnchorElement>('.cinder-tool-call-rail__result a');
    expect(link?.getAttribute('href')).toBe('/workflows/morning-briefing');
    expect(text(link)).toBe('→ Morning briefing');
    // Without onSelect the row stays the focusable container it was, and holds the link.
    expect(container.querySelector('.cinder-tool-call-rail__hit')).toBeNull();
    expect(container.querySelector('.cinder-tool-call-rail__row')?.contains(link)).toBe(true);
  });

  test('with onSelect the link is not inside a button: a button covers the row and the link is above it', async () => {
    const onSelect = mock((_id: string) => undefined);
    const { container } = render(ToolCallRail, { props: { calls: [created], onSelect } });
    const link = container.querySelector<HTMLAnchorElement>('a.cinder-tool-call-rail__result-link');
    expect(link).not.toBeNull();
    expect(link?.closest('button')).toBeNull();
    const row = container.querySelector('.cinder-tool-call-rail__row')!;
    expect(row.hasAttribute('data-cinder-linked')).toBe(true);
    const hit = row.querySelector<HTMLButtonElement>('button.cinder-tool-call-rail__hit')!;
    expect(hit.dataset['cinderToolCallRow']).toBe('create');
    // The button keeps the row's whole text as its name and its pressed state.
    expect(hit.getAttribute('aria-label')).toBe(
      'Create workflow Morning briefing → Morning briefing 0.8s',
    );
    expect(hit.getAttribute('aria-pressed')).toBe('false');
    await fireEvent.click(hit);
    expect(onSelect).toHaveBeenCalledWith('create');
    // The link is its own click target: a click on it selects nothing.
    link?.addEventListener('click', (event) => event.preventDefault());
    await fireEvent.click(link!);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  test('a row with no address, or whose result is not after an arrow, draws no link', () => {
    const calls: Call[] = [
      { ...created, id: 'plain', resultHref: undefined },
      {
        id: 'waiting',
        name: 'Issue refund',
        status: 'waiting',
        resultHref: '/workflows/not-here',
      },
      {
        id: 'approved',
        name: 'Issue refund',
        status: 'approved',
        decision: 'Approved by you 10:33 AM',
        resultHref: '/workflows/not-here',
      },
    ];
    const { container } = render(ToolCallRail, { props: { calls, onSelect: () => undefined } });
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('.cinder-tool-call-rail__hit')).toBeNull();
    expect(container.querySelectorAll('button.cinder-tool-call-rail__row')).toHaveLength(3);
  });

  test('the link and the covering button are styled so the link sits above the button', () => {
    expect(cssText).toMatch(/\.cinder-tool-call-rail__hit\s*\{[^}]*position:\s*absolute/);
    expect(cssText).toMatch(/\.cinder-tool-call-rail__result-link\s*\{[^}]*z-index:\s*1/);
  });
});

describe('ToolCallRail narrow and large text', () => {
  const root = cssText.match(/\n {2}\.cinder-tool-call-rail \{[^}]*\}/)?.[0] ?? '';

  test('the line height is a ratio, so a larger text size grows the line', () => {
    expect(root).toMatch(/line-height:\s*[\d.]+;/);
    expect(root).not.toMatch(/line-height:\s*[\d.]+rem/);
  });

  test('the rows bleed is clipped so the rail never scrolls sideways', () => {
    expect(root).toContain('overflow-x: clip');
    expect(root).toContain('overflow-clip-margin');
  });
});

describe('ToolCallRail round-three rules', () => {
  const flat = cssText.replace(/\s+/g, ' ');

  // A phone row's text, and a row whose text a reader enlarged, ended in an ellipsis or ran past
  // the row. In the narrow layout the name and the detail wrap and the row grows to hold them.
  test('the narrow layout wraps the name and the detail instead of clipping them', () => {
    const narrow = flat.slice(flat.indexOf('@container cinder-tool-call-rail (max-width: 28rem)'));
    expect(narrow).toMatch(/__detail \{[^}]*white-space: normal;/);
    expect(narrow).toMatch(/__name \{ white-space: normal; \}/);
    expect(narrow).toMatch(/__input, \.cinder-tool-call-rail__result \{[^}]*white-space: normal;/);
    expect(narrow).not.toMatch(/__detail \{[^}]*white-space: nowrap;/);
  });

  test('a quiet link has a hover and a pressed fill and draws its ring inside its own box', () => {
    expect(flat).toMatch(/__link:hover \{ background: var\(--cinder-surface-hover\);/);
    expect(flat).toMatch(/__link:active \{ background: var\(--cinder-surface-pressed\); \}/);
    expect(flat).toMatch(
      /__link:focus-visible \{[^}]*box-shadow: inset 0 0 0 var\(--cinder-ring-width\)/,
    );
  });
});
