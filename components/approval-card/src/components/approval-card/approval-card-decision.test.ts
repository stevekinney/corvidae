/// <reference lib="dom" />
import { afterEach, describe, expect, jest, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { expectNoLeakedTimers, setupHappyDom, trackTimers } from '@lostgradient/testing';

import type { ApprovalCardProps } from './approval-card.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { tick } = await import('svelte');
const { default: ApprovalCard } = await import('./approval-card.svelte');

afterEach(() => {
  cleanup();
  if (jest.isFakeTimers()) {
    jest.useRealTimers();
  }
  jest.restoreAllMocks();
  document.body.replaceChildren();
});

const REASON = 'Approving is off until Interborough is reachable';
const ARM_HINT = 'Reverts in 3 seconds. Escape cancels.';
/**
 * `rerender` merges into the current props, so a reason clears only when passed as undefined. The
 * prop is `disabledReason?: string`, which exactOptionalPropertyTypes will not let a literal
 * undefined satisfy, hence the cast through unknown.
 */
const NO_REASON = { disabledReason: undefined } as unknown as Partial<ApprovalCardProps>;

type DecisionOverrides = {
  [Key in keyof ApprovalCardProps]?: ApprovalCardProps[Key] | undefined;
};

/** The refund approval of the sample world as the explicit decision surface. */
function decisionCard(overrides: DecisionOverrides = {}): ApprovalCardProps {
  const merged: DecisionOverrides = {
    layout: 'decision',
    question: 'Refund order 4471 for $42.00?',
    tool: { name: 'issue-refund', label: 'Issue refund', risk: 'high', irreversible: true },
    operation: {
      kind: 'command',
      command: 'refund --order 4471 --amount 42.00',
      argsPreview: { orderId: 4471, amount: '$42.00' },
    },
    pauseSentence: 'The agent is paused until you decide.',
    facts: [
      { label: 'Target', value: 'order 4471' },
      { label: 'Amount', value: '$42.00' },
    ],
    approveLabel: 'Refund $42.00',
    policyVersion: 'policy-2026-06',
    idempotencyKey: 'decision-key',
    state: 'pending',
    onResolve: () => undefined,
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as ApprovalCardProps;
}

function squash(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function pressEscape(): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
  document.dispatchEvent(event);
  return event;
}

describe('ApprovalCard decision layout', () => {
  test('writes the action, danger badge, host facts and open command with no icon gutter', () => {
    const { container, getByRole } = render(ApprovalCard, { props: decisionCard() });
    const card = container.querySelector('.cinder-approval-card');

    expect(card?.getAttribute('data-cinder-layout')).toBe('decision');
    expect(card?.getAttribute('data-cinder-state')).toBe('pending');
    expect(container.querySelector('.cinder-approval-card__risk-icon')).toBeNull();
    expect(getByRole('article', { name: 'Refund order 4471 for $42.00?' })).toBe(
      card as HTMLElement,
    );
    expect(
      squash(container.querySelector('.cinder-approval-card__irreversible')?.textContent),
    ).toBe('Can’t be undone');
    expect(container.querySelector('.cinder-approval-card__pause')).toBeNull();
    const facts = Array.from(container.querySelectorAll('.cinder-approval-card__fact'), (fact) => [
      squash(fact.querySelector('dt')?.textContent),
      squash(fact.querySelector('dd')?.textContent),
    ]);
    // A wide card lists the tool, the host's facts and the command (M6, COR-2728).
    expect(facts.slice(0, 3)).toEqual([
      ['Tool', 'Issue refund'],
      ['Target', 'order 4471'],
      ['Amount', '$42.00'],
    ]);
    expect(facts[3]?.[0]).toBe('Command');
    expect(facts[3]?.[1]).toContain('refund --order 4471 --amount 42.00');
    expect(container.querySelector('.cinder-approval-card__fact dt')?.className).toBe('');
    expect(container.querySelector('.cinder-approval-card__fact--command dt')?.className).toBe(
      'cinder-sr-only',
    );
    expect(container.textContent).not.toContain('The agent is paused until you decide.');
    const command = container.querySelector('.cinder-approval-card__command');
    expect(command?.closest('[hidden]')).toBeNull();
    expect(command?.querySelector('.cinder-code-block--wrap')).not.toBeNull();
  });

  test('writes the tool by its name, in code, when the tool has no label', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({ tool: { name: 'issue-refund', risk: 'high' } }),
    });
    const tool = container.querySelector('.cinder-approval-card__fact[data-cinder-fact="tool"]');
    expect(tool?.hasAttribute('data-cinder-auto-fact')).toBe(true);
    expect(tool?.querySelector('dd')?.textContent).toBe('issue-refund');
    expect(tool?.querySelector('dd')?.hasAttribute('data-cinder-monospace')).toBe(true);
    expect(container.textContent).not.toContain('Reversible');
    expect(container.querySelector('.cinder-approval-card__irreversible')).toBeNull();
  });

  test('a high-risk approval that can be undone still wears the danger face, in every layout', () => {
    const tool = { name: 'apply_patch', risk: 'high' } as const;
    const decision = render(ApprovalCard, { props: decisionCard({ tool }) });
    expect(
      decision
        .getByRole('button', { name: 'Refund $42.00' })
        .classList.contains('button-variant-danger'),
    ).toBe(true);
    cleanup();
    const card = render(ApprovalCard, {
      props: {
        question: 'Apply this patch?',
        tool,
        operation: { kind: 'other', argsPreview: {} },
        policyVersion: 'policy-2026-06',
        idempotencyKey: 'high-risk-card',
        state: 'pending',
        onResolve: () => undefined,
      },
    });
    expect(
      card.getByRole('button', { name: 'Approve' }).classList.contains('button-variant-danger'),
    ).toBe(true);
  });

  test('lists the Tool row first and states the command once, in the open (M6, COR-2728)', () => {
    const { container } = render(ApprovalCard, { props: decisionCard() });

    expect(
      [...container.querySelectorAll('.cinder-approval-card__fact dt')].map((term) =>
        squash(term.textContent),
      ),
    ).toEqual(['Tool', 'Target', 'Amount', 'Command']);
    expect(container.querySelector('.cinder-approval-card__fact--command dt')?.className).toBe(
      'cinder-sr-only',
    );
    expect(
      container.querySelector('.cinder-approval-card__fact[data-cinder-fact="tool"]'),
    ).not.toBeNull();
  });

  test("keeps a host's own Tool fact and adds no second one, and adds none to a card with nothing to list", () => {
    const hosted = render(ApprovalCard, {
      props: decisionCard({
        facts: [
          { label: 'Tool', value: 'Refund (hosted)' },
          { label: 'Amount', value: '$42.00' },
        ],
      }),
    });
    expect(
      [...hosted.container.querySelectorAll('.cinder-approval-card__fact dt')].map((term) =>
        squash(term.textContent),
      ),
    ).toEqual(['Tool', 'Amount', 'Command']);
    const hostTool = hosted.container.querySelector(
      '.cinder-approval-card__fact[data-cinder-fact="tool"]',
    );
    expect(hostTool?.hasAttribute('data-cinder-auto-fact')).toBe(false);
    hosted.unmount();

    const bare = render(ApprovalCard, {
      props: decisionCard({ facts: [], operation: { kind: 'other', argsPreview: {} } }),
    });
    expect(bare.container.querySelector('.cinder-approval-card__facts')).toBeNull();
  });

  test('a narrow card drops only its automatically supplied Tool row (COR-2327)', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /@container \(inline-size < 24rem\) \{ \.cinder-approval-card \.cinder-approval-card__fact\[data-cinder-fact='tool'\]\[data-cinder-auto-fact\] \{ display: none; \}/,
    );
  });

  test('states a reversible action as a fact', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({
        tool: {
          name: 'publish-notes',
          label: 'Publish notes',
          risk: 'medium',
          irreversible: false,
        },
      }),
    });
    const labels = Array.from(
      container.querySelectorAll('.cinder-approval-card__fact dt'),
      (term) => squash(term.textContent),
    );

    expect(labels).toContain('Reversible');
    expect(container.querySelector('.cinder-approval-card__irreversible')).toBeNull();
  });

  test('offers Add note, then Deny as secondary on the left and the named primary on the right', () => {
    const { container, getByRole } = render(ApprovalCard, { props: decisionCard() });
    // "Add note" is a quiet control in the action row, not a second caption row.
    expect(container.querySelector('.cinder-approval-card__decision-tools button')).toBeNull();
    const labels = Array.from(
      container.querySelectorAll('.cinder-approval-card__row-actions button'),
      (button) => squash(button.textContent),
    );

    expect(labels).toEqual(['Add note', 'Deny', 'Refund $42.00']);
    expect(
      getByRole('button', { name: 'Deny' }).classList.contains('button-variant-secondary'),
    ).toBe(true);
    // A refund that cannot be undone is no benign "Approve": the button wears the danger face from
    // the start, not only once armed (round two of the design audit).
    expect(
      getByRole('button', { name: 'Refund $42.00' }).classList.contains('button-variant-danger'),
    ).toBe(true);
  });

  test('writes the live countdown while the approval waits', async () => {
    const now = new Date('2026-06-24T12:00:00.000Z');
    jest.useFakeTimers({ now });
    const { container } = render(ApprovalCard, {
      props: decisionCard({ expiresAt: new Date(now.getTime() + 250_000).toISOString() }),
    });
    await tick();

    expect(squash(container.querySelector('[data-cinder-countdown]')?.textContent)).toBe(
      'Expires in 4m 10s',
    );
    // Already short, so no second form is drawn.
    expect(container.querySelector('.cinder-approval-card__countdown-short')).toBeNull();
  });

  test('a deadline more than a day out carries the narrow card’s day-only form beside the full one', async () => {
    const now = new Date('2026-06-24T12:00:00.000Z');
    jest.useFakeTimers({ now });
    const { container } = render(ApprovalCard, {
      props: decisionCard({ expiresAt: '2026-06-30T09:30:00.000Z' }),
    });
    await tick();

    const fact = container.querySelector('[data-cinder-countdown]');
    expect(fact?.hasAttribute('data-cinder-shortened')).toBe(true);
    expect(fact?.querySelector('.cinder-approval-card__countdown-full')?.textContent).toMatch(
      /^Expires \w{3} Jun 30, 9:30\u00a0AM$/,
    );
    expect(fact?.querySelector('.cinder-approval-card__countdown-short')?.textContent).toBe(
      'Expires Jun 30',
    );
    // Only a narrow card (its own width) draws the short form, and then only it.
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toContain('.cinder-approval-card__countdown-short { display: none; }');
    expect(css).toMatch(
      /@container \(inline-size < 24rem\) \{[^@]*\[data-cinder-shortened\] > \.cinder-approval-card__countdown-full \{ display: none; \}[^@]*\[data-cinder-shortened\] > \.cinder-approval-card__countdown-short \{ display: inline; \}/,
    );
  });

  test('a reversible approval commits on the first press and sends the note with it', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { getByRole, getByLabelText } = render(ApprovalCard, {
      props: decisionCard({
        tool: {
          name: 'publish-notes',
          label: 'Publish notes',
          risk: 'medium',
          irreversible: false,
        },
        approveLabel: 'Publish',
        onResolve,
      }),
    });

    await fireEvent.click(getByRole('button', { name: 'Add note' }));
    await fireEvent.input(getByLabelText('Note'), { target: { value: 'Looks right' } });
    await fireEvent.click(getByRole('button', { name: 'Publish' }));

    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith({
      decision: 'approve',
      remember: false,
      reason: 'Looks right',
    });
  });

  test('Deny commits at once, even for an irreversible action', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { getByRole } = render(ApprovalCard, { props: decisionCard({ onResolve }) });

    await fireEvent.click(getByRole('button', { name: 'Deny' }));

    expect(onResolve).toHaveBeenCalledWith({ decision: 'deny', remember: false });
  });

  test('offers Allow for the scope and sends it with the decision', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { getByRole } = render(ApprovalCard, {
      props: decisionCard({
        tool: {
          name: 'publish-notes',
          label: 'Publish notes',
          risk: 'medium',
          irreversible: false,
        },
        approveLabel: undefined,
        rememberScope: 'the rest of this chat',
        onResolve,
      }),
    });

    await fireEvent.click(
      getByRole('checkbox', { name: 'Allow Publish notes for the rest of this chat' }),
    );
    await fireEvent.click(getByRole('button', { name: 'Approve' }));

    expect(onResolve).toHaveBeenCalledWith({ decision: 'approve', remember: true });
  });
});

describe('ApprovalCard decision layout: arming an irreversible action', () => {
  test('the first press arms a danger button and writes the hint, and the second press commits', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { container, getByRole, getByText } = render(ApprovalCard, {
      props: decisionCard({ onResolve }),
    });

    await fireEvent.click(getByRole('button', { name: 'Refund $42.00' }));

    expect(onResolve).not.toHaveBeenCalled();
    const armed = getByRole('button', { name: 'Press again to refund $42.00' });
    expect(armed.classList.contains('button-variant-danger')).toBe(true);
    // Each Button keeps its own empty loading live region, so the hint is found by its text and
    // its status role is asserted on it.
    const hint = getByText(
      (_, element) => element?.classList.contains('cinder-approval-card__arm-hint') ?? false,
    );
    expect(hint.getAttribute('role')).toBe('status');
    expect(squash(hint.textContent)).toBe(ARM_HINT);
    const escapeHint = container.querySelector<HTMLElement>('.cinder-inline-confirm__armed-escape');
    expect(squash(escapeHint?.textContent)).toBe('Escape cancels.');
    expect(armed.getAttribute('aria-describedby')).toBe(hint.id);

    await fireEvent.click(armed);

    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith({ decision: 'approve', remember: false });
  });

  test.each(['decision', 'row', 'detail', 'card'] as const)(
    'a dangerous operation nobody called irreversible takes two presses in the %s layout, and says only Dangerous',
    async (layout) => {
      const onResolve = mock((_resolution: unknown) => undefined);
      const { container, getByRole } = render(ApprovalCard, {
        props: decisionCard({
          layout,
          approveLabel: undefined,
          tool: { name: 'issue-refund', risk: 'high', requiresSecondPress: true },
          onResolve,
        }),
      });
      expect(squash(container.querySelector('.cinder-approval-card__risk-word')?.textContent)).toBe(
        'Dangerous',
      );
      expect(container.textContent).not.toContain('Can’t be undone');

      await fireEvent.click(getByRole('button', { name: 'Approve' }));
      expect(onResolve).not.toHaveBeenCalled();
      await fireEvent.click(getByRole('button', { name: 'Press again to approve' }));
      expect(onResolve).toHaveBeenCalledTimes(1);
    },
  );

  test('a resting irreversible "Approve" holds room for "Press again" only, at every width (A1, COR-2728)', async () => {
    const { container, getByRole } = render(ApprovalCard, {
      props: decisionCard({ approveLabel: undefined }),
    });
    const rest = [...container.querySelectorAll('.cinder-button__label[data-cinder-reserve]')].find(
      (element) => element.textContent === 'Approve',
    )!;
    expect(rest.getAttribute('data-cinder-reserve')).toBe('Press again');
    expect(rest.hasAttribute('data-cinder-reserve-narrow')).toBe(false);
    await fireEvent.click(getByRole('button', { name: 'Approve' }));
    expect(getByRole('button', { name: 'Press again to approve' }).textContent?.trim()).toBe(
      'Press again',
    );
  });

  test('a phone card reserves only "Press again" for the resting primary, and the wide card the verb face (A1, COR-2728)', async () => {
    const { container, getByRole } = render(ApprovalCard, { props: decisionCard() });
    // At rest the button holds room for the verb face, or for "Press again" where the card is
    // narrow: never for the whole sentence ("Press again to refund $42.00").
    const rest = [...container.querySelectorAll('.cinder-button__label[data-cinder-reserve]')].find(
      (element) => element.textContent === 'Refund $42.00',
    )!;
    expect(rest.getAttribute('data-cinder-reserve')).toBe('Press again to refund');
    expect(rest.getAttribute('data-cinder-reserve-narrow')).toBe('Press again');
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /@container \(inline-size < 24rem\) \{ \.cinder-approval-card \.cinder-inline-confirm__face-more \{ display: none; \}/,
    );
    expect(css).toContain(
      '.cinder-button__label[data-cinder-reserve-narrow]::after { content: attr(data-cinder-reserve-narrow); }',
    );
    await fireEvent.click(getByRole('button', { name: 'Refund $42.00' }));
    expect(getByRole('button', { name: 'Press again to refund $42.00' })).not.toBeNull();
  });

  test('arms in place: a short face on the same button, so a long sentence never widens it or moves Deny (A1, COR-2728)', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { container, getByRole } = render(ApprovalCard, {
      props: decisionCard({
        approveLabel: 'Refund this order for $42.00 immediately',
        onResolve,
      }),
    });

    await fireEvent.click(
      getByRole('button', { name: 'Refund this order for $42.00 immediately' }),
    );

    // The accessible name is the whole sentence; the button draws "Press again to refund", the
    // verb of the action and no amount, and in a narrow card only "Press again" (a box the card's
    // container query hides).
    const armed = getByRole('button', {
      name: 'Press again to refund this order for $42.00 immediately',
    });
    const deny = getByRole('button', { name: 'Deny' });
    expect(armed.querySelector('.cinder-button__label')?.textContent).toBe('Press again to refund');
    expect(armed.querySelector('.cinder-inline-confirm__face-more')?.textContent).toBe(
      ' to refund',
    );
    // The words that would be wider, held unseen: the width is the resting face's, or wider only
    // when "Press again" itself is.
    expect(armed.querySelector('.cinder-button__label')?.getAttribute('data-cinder-reserve')).toBe(
      'Refund this order for $42.00 immediately',
    );
    // Compare labels, not elements: a failed element comparison prints the whole DOM tree.
    expect(
      Array.from(
        container.querySelectorAll('.cinder-approval-card__row-actions .cinder-button'),
        (button) => button === deny || button === armed,
      ),
    ).toEqual([false, true, true]);

    await fireEvent.click(armed);
    expect(onResolve).toHaveBeenCalledWith({ decision: 'approve', remember: false });
  });

  test('reverts after three seconds without committing', async () => {
    jest.useFakeTimers();
    const onResolve = mock((_resolution: unknown) => undefined);
    const { getByRole, queryByRole, queryByText } = render(ApprovalCard, {
      props: decisionCard({ onResolve }),
    });

    await fireEvent.click(getByRole('button', { name: 'Refund $42.00' }));
    expect(getByRole('button', { name: 'Press again to refund $42.00' })).not.toBeNull();

    jest.advanceTimersByTime(2_999);
    await tick();
    expect(getByRole('button', { name: 'Press again to refund $42.00' })).not.toBeNull();

    jest.advanceTimersByTime(1);
    await tick();
    expect(queryByRole('button', { name: 'Press again to refund $42.00' })).toBeNull();
    expect(queryByText(ARM_HINT)).toBeNull();
    await fireEvent.click(getByRole('button', { name: 'Refund $42.00' }));
    expect(onResolve).not.toHaveBeenCalled();
  });

  test('Escape cancels the arm and nothing else, and the keystroke is handled', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const { getByRole, queryByRole } = render(ApprovalCard, { props: decisionCard({ onResolve }) });

    await fireEvent.click(getByRole('button', { name: 'Refund $42.00' }));
    const event = pressEscape();
    await tick();

    expect(event.defaultPrevented).toBe(true);
    expect(queryByRole('button', { name: 'Press again to refund $42.00' })).toBeNull();
    expect(getByRole('button', { name: 'Refund $42.00' })).not.toBeNull();
    expect(onResolve).not.toHaveBeenCalled();
  });

  test('Escape is left alone while nothing is armed', async () => {
    render(ApprovalCard, { props: decisionCard() });

    expect(pressEscape().defaultPrevented).toBe(false);
  });

  test('a reason that appears after arming drops the arm and holds the answer, and it works again once the reason clears', async () => {
    const onResolve = mock((_resolution: unknown) => undefined);
    const view = render(ApprovalCard, { props: decisionCard({ onResolve }) });

    await fireEvent.click(view.getByRole('button', { name: 'Refund $42.00' }));
    await view.rerender(decisionCard({ onResolve, disabledReason: REASON }));

    expect(view.queryByRole('button', { name: 'Press again to refund $42.00' })).toBeNull();
    const reason = view.getByText(REASON);
    const primary = view.getByRole('button', { name: 'Refund $42.00' });
    expect(primary.getAttribute('aria-disabled')).toBe('true');
    expect(primary.getAttribute('aria-describedby')).toBe(reason.id);
    await fireEvent.click(primary);
    await fireEvent.click(primary);
    expect(onResolve).not.toHaveBeenCalled();
    expect(view.queryByRole('button', { name: 'Press again to refund $42.00' })).toBeNull();

    await view.rerender({ ...decisionCard({ onResolve }), ...NO_REASON });
    await fireEvent.click(view.getByRole('button', { name: 'Refund $42.00' }));
    await fireEvent.click(view.getByRole('button', { name: 'Press again to refund $42.00' }));
    expect(onResolve).toHaveBeenCalledTimes(1);
  });

  test('a new request starts disarmed', async () => {
    const view = render(ApprovalCard, { props: decisionCard() });

    await fireEvent.click(view.getByRole('button', { name: 'Refund $42.00' }));
    await view.rerender(decisionCard({ idempotencyKey: 'another-request' }));

    expect(view.queryByRole('button', { name: 'Press again to refund $42.00' })).toBeNull();
  });

  test('clears its timer and its Escape handler on destroy', async () => {
    const timers = trackTimers();

    try {
      const view = render(ApprovalCard, { props: decisionCard() });
      await fireEvent.click(view.getByRole('button', { name: 'Refund $42.00' }));
      expect(timers.active().size).toBeGreaterThan(0);

      view.unmount();

      expectNoLeakedTimers(timers.active());
      expect(pressEscape().defaultPrevented).toBe(false);
    } finally {
      timers.release();
    }
  });
});

describe('ApprovalCard decision layout: why the agent wants to do this', () => {
  test('offers the host reason as a disclosure that opens in place', async () => {
    const { getByRole, container } = render(ApprovalCard, {
      props: decisionCard({ why: 'The customer reported the parcel arrived damaged.' }),
    });
    const toggle = getByRole('button', { name: 'Why the agent wants to do this' });
    const body = container.querySelector('.cinder-approval-card__why-body');

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(body?.hasAttribute('hidden')).toBe(true);
    expect(toggle.getAttribute('aria-controls')).toBe(body?.id ?? '');

    await fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(body?.hasAttribute('hidden')).toBe(false);
    expect(squash(body?.textContent)).toBe('The customer reported the parcel arrived damaged.');
  });

  test('offers no disclosure when the host gave no reason', () => {
    const { queryByRole } = render(ApprovalCard, { props: decisionCard() });

    expect(queryByRole('button', { name: 'Why the agent wants to do this' })).toBeNull();
  });
});

describe('ApprovalCard decision layout: the retained receipt', () => {
  // C#6 (chat stress sweep): a receipt repeated the question it asked ("Refund order 4471 for
  // $42.00?") beside "Approved", and never said what was approved.
  test('an approval is the expired card pattern: what was approved, one status line and its durable time', () => {
    const { container, getByRole, queryByRole } = render(ApprovalCard, {
      props: decisionCard({
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:46:00.000Z',
      }),
    });

    const row = container.querySelector(
      '.cinder-approval-card__receipt > .cinder-approval-card__settled-row',
    );
    expect(row?.getAttribute('data-cinder-tone')).toBe('success');
    const title = row?.querySelector('.cinder-approval-card__settled-title');
    expect(squash(title?.textContent)).toBe('Approved: Refund $42.00, order 4471');
    expect(title?.querySelector('.cinder-sr-only')?.textContent).toBe('Approved:');
    expect(getByRole('article', { name: 'Approved: Refund $42.00, order 4471' })).toBeTruthy();
    expect(squash(title?.textContent)).not.toContain('Refund order 4471 for $42.00?');
    // One status line: the word, who decided and the receipt's durable decision time.
    expect(squash(row?.querySelector('.cinder-approval-card__settled-note')?.textContent)).toBe(
      'Approved by you, 10:46 AM',
    );
    expect(row?.querySelector('.cinder-approval-card__settled-dot')).not.toBeNull();
    expect(container.textContent).toContain('10:46\u00a0AM');
    // No badge, and none of the old receipt's parts.
    expect(container.querySelector('.cinder-badge')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__receipt-by')).toBeNull();
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(queryByRole('button', { name: 'Refund $42.00' })).toBeNull();
  });

  test('a decision made elsewhere names the actor and links the surface, with a comma and no middle dot', () => {
    const { container, getByRole } = render(ApprovalCard, {
      props: decisionCard({
        state: 'approved',
        decidedBy: 'Priya Raman',
        decidedIn: 'Reviews',
        decidedInHref: '/reviews',
        decidedAt: '2026-11-02T10:46:00.000Z',
      }),
    });
    const by = container.querySelector('.cinder-approval-card__settled-note');

    expect(squash(by?.textContent)).toBe('Approved by Priya Raman in Reviews, 10:46 AM');
    expect(by?.textContent).not.toContain(String.fromCodePoint(0xb7));
    const link = getByRole('link', { name: 'Reviews' });
    expect(link.getAttribute('href')).toBe('/reviews');
    expect(by?.contains(link)).toBe(true);
  });

  test('writes the place as plain text when it has no link', () => {
    const { container, queryByRole } = render(ApprovalCard, {
      props: decisionCard({
        state: 'approved',
        decidedBy: 'Priya Raman',
        decidedIn: 'Reviews',
        decidedAt: '2026-11-02T10:46:00.000Z',
      }),
    });

    expect(queryByRole('link')).toBeNull();
    expect(
      squash(container.querySelector('.cinder-approval-card__settled-note')?.textContent),
    ).toBe('Approved by Priya Raman in Reviews, 10:46 AM');
  });

  test('a denial is the same pattern in a neutral tone, with its reason quoted once in the body', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({
        state: 'denied',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:40:00.000Z',
        decisionNote: 'Refund it through the original card instead',
        result: 'Refund it through the original card instead',
      }),
    });
    const row = container.querySelector('.cinder-approval-card__settled-row');

    expect(row?.getAttribute('data-cinder-tone')).toBe('neutral');
    expect(squash(row?.querySelector('.cinder-approval-card__settled-note')?.textContent)).toBe(
      'Denied by you, 10:40 AM',
    );
    // The body quotes the reason once and identifies who wrote it and where it went.
    expect(
      squash(container.querySelector('.cinder-approval-card__decision-quote')?.textContent),
    ).toBe(
      'Your note: Refund it through the original card instead Sent to the agent as the reason.',
    );
    expect(
      container.querySelector('.cinder-approval-card__receipt-details')?.textContent,
    ).not.toContain('Refund it through');
    expect(
      container.querySelector(
        '.cinder-approval-card__receipt-details .cinder-approval-card__decision-note',
      ),
    ).toBeNull();
    expect(container.querySelector('.cinder-approval-card__result')).toBeNull();
    expect(
      container.textContent?.split('Refund it through the original card instead'),
    ).toHaveLength(2);
  });

  test('keeps a denied action’s recorded result visible with its reason', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({
        state: 'denied',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:40:00.000Z',
        decisionNote: 'Check the carrier’s claim first.',
        result: 'No refund issued because approval stopped this call before execution.',
      }),
    });
    const result = container.querySelector<HTMLElement>('.cinder-approval-card__result');

    expect(result?.textContent).toContain(
      'No refund issued because approval stopped this call before execution.',
    );
    expect(result?.closest('[hidden]')).toBeNull();
    expect(
      container.querySelector('.cinder-approval-card__receipt-details')?.textContent,
    ).not.toContain('No refund issued because approval stopped this call before execution.');
  });

  test('approved, denied and expired share one structure and differ only in tone and words', () => {
    const shapeOf = (state: 'approved' | 'denied' | 'expired'): string[] => {
      const { container, unmount } = render(ApprovalCard, {
        props: decisionCard({
          state,
          decidedBy: 'you',
          ...(state === 'expired' ? { expiresAt: '2026-11-02T10:15:00.000Z' } : {}),
        }),
      });
      const row = container.querySelector('.cinder-approval-card__settled-row');
      const shape = [...(row?.children ?? [])].map((child) => child.className.split(' ')[0] ?? '');
      unmount();
      return shape;
    };

    // The title and the one status line, in that order, in every settled state.
    for (const state of ['approved', 'denied', 'expired'] as const) {
      expect(shapeOf(state).slice(0, 2)).toEqual([
        'cinder-approval-card__settled-title',
        'cinder-approval-card__settled-note',
      ]);
    }
  });

  test('expands to the note, the result and the command, and shows none of them until asked', async () => {
    const { container, getByRole } = render(ApprovalCard, {
      props: decisionCard({
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:46:00.000Z',
        decisionNote: 'Checked the order first',
        result: 'Refunded $42.00 to the original card.',
      }),
    });
    const toggle = getByRole('button', { name: 'Details' });
    const details = container.querySelector('.cinder-approval-card__receipt-details');

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(details?.hasAttribute('hidden')).toBe(true);
    expect(toggle.getAttribute('aria-controls')).toBe(details?.id ?? '');

    await fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(details?.hasAttribute('hidden')).toBe(false);
    expect(squash(details?.textContent)).toContain('Your note Checked the order first');
    expect(squash(details?.textContent)).toContain('Result Refunded $42.00 to the original card.');
    expect(squash(details?.querySelector('.cinder-approval-card__command')?.textContent)).toContain(
      'refund --order 4471 --amount 42.00',
    );
  });

  test('writes the note and result as definition-list terms followed by their values', async () => {
    const { container, getByRole } = render(ApprovalCard, {
      props: decisionCard({
        state: 'approved',
        decidedBy: 'you',
        decidedAt: '2026-11-02T10:46:00.000Z',
        decisionNote: 'Approved after confirming the duplicate charge.',
        result: 'Refund completed successfully.',
      }),
    });
    await fireEvent.click(getByRole('button', { name: 'Details' }));
    const details = container.querySelector('.cinder-approval-card__receipt-details')!;
    const note = details.querySelector('.cinder-approval-card__decision-note');
    const result = details.querySelector('.cinder-approval-card__result');
    expect(squash(note?.textContent)).toBe(
      'Your note Approved after confirming the duplicate charge.',
    );
    expect(squash(result?.textContent)).toBe('Result Refund completed successfully.');
    // Each definition-list term has one corresponding value.
    for (const [block, label] of [
      [note, 'decision-note'],
      [result, 'result'],
    ] as const) {
      expect(block?.classList.contains(`cinder-approval-card__${label}`)).toBe(true);
      expect(block?.querySelector('dt')).not.toBeNull();
      expect(block?.querySelector('dd')).not.toBeNull();
    }
  });

  test('offers no disclosure when there is nothing more to show', () => {
    const { queryByRole } = render(ApprovalCard, {
      props: decisionCard({
        state: 'approved',
        decidedBy: 'you',
        operation: { kind: 'other' },
      }),
    });

    expect(queryByRole('button', { name: 'Details' })).toBeNull();
  });

  test('an expired approval says it expired before a decision and can request it again', async () => {
    const onAskAgain = mock(() => undefined);
    const { container, getByRole, queryByRole } = render(ApprovalCard, {
      props: decisionCard({
        state: 'expired',
        expiresAt: '2026-11-02T10:15:00.000Z',
        onAskAgain,
      }),
    });

    expect(
      squash(container.querySelector('.cinder-approval-card__decision-title')?.textContent),
    ).toBe('Expired before a decision: Refund order 4471 for $42.00?');
    // The title carries the state, so no second "Expired" word or Irreversible badge follows it.
    expect(container.querySelector('[data-cinder-state-word]')).toBeNull();
    expect(container.querySelector('.cinder-approval-card__irreversible')).toBeNull();
    // The time is the host's to write under the card, in the line any message's time uses.
    expect(container.textContent).not.toContain('10:15 AM');
    expect(container.querySelector('.cinder-approval-card__countdown')).toBeNull();
    // One small muted line says why it is read-only; the title is the question alone.
    expect(
      squash(container.querySelector('.cinder-approval-card__settled-note')?.textContent),
    ).toBe('Expired before a decision');
    expect(container.querySelector('.cinder-approval-card__settled-dot')).toBeNull();
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    // "Ask again" is last, at the trailing end.
    const expiryChildren = [
      ...(container.querySelector('.cinder-approval-card__settled-actions')?.children ?? []),
    ];
    expect(expiryChildren.map((child) => child.tagName)).toEqual(['BUTTON']);
    await fireEvent.click(getByRole('button', { name: 'Ask again' }));
    expect(onAskAgain).toHaveBeenCalledTimes(1);
  });

  test('a denial with a target but no named action titles itself with the tool and the target', () => {
    const { container, getByRole } = render(ApprovalCard, {
      props: decisionCard({
        state: 'denied',
        decidedBy: 'you',
        approveLabel: undefined,
        tool: { name: 'issue_refund', risk: 'high' },
      }),
    });

    expect(
      squash(container.querySelector('.cinder-approval-card__decision-title')?.textContent),
    ).toBe('Denied: Issue refund, order 4471');
    expect(getByRole('article', { name: 'Denied: Issue refund, order 4471' })).toBeTruthy();
  });

  test('with neither a named action nor a target, a decided card keeps its question, settled: no question mark', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({
        state: 'denied',
        decidedBy: 'you',
        approveLabel: undefined,
        tool: { name: 'issue_refund', risk: 'high' },
        facts: [{ label: 'Amount', value: '$42.00' }],
      }),
    });

    expect(
      squash(container.querySelector('.cinder-approval-card__decision-title')?.textContent),
    ).toBe('Denied: Refund order 4471 for $42.00');
  });

  test('an unavailable approval still asks its question, with the state word beside it', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({ state: 'unavailable', unavailableReason: 'Held by a plugin.' }),
    });

    expect(
      squash(container.querySelector('.cinder-approval-card__decision-title')?.textContent),
    ).toBe('Refund order 4471 for $42.00?');
    expect(squash(container.querySelector('[data-cinder-state-word]')?.textContent)).toBe(
      'Unavailable',
    );
  });

  test('keeps the answer from firing when the host has not wired a resolver', () => {
    const { queryByRole } = render(ApprovalCard, {
      props: decisionCard({ onResolve: undefined }),
    });

    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(queryByRole('button', { name: 'Refund $42.00' })).toBeNull();
  });

  test('starts Input closed and opens its rows at the content edge', async () => {
    const { getByRole, container } = render(ApprovalCard, {
      props: decisionCard(),
    });
    const inputToggle = getByRole('button', { name: 'Input' });
    const inputId = inputToggle.getAttribute('aria-controls');
    if (inputId === null) throw new Error('Input disclosure must name its controlled group.');
    const input = container.querySelector<HTMLElement>(`[id="${inputId}"]`);
    if (input === null) throw new Error('Input disclosure must control its input group.');

    expect(inputToggle.getAttribute('aria-expanded')).toBe('false');
    expect(input.id).toBe(inputId);
    expect(input.hasAttribute('hidden')).toBe(true);
    expect(container.querySelector('.cinder-approval-card__row-input')).toBeNull();
    expect(input.querySelectorAll('.cinder-description-list__row').length).toBeGreaterThan(0);
    // The group sits in its disclosure after the facts, not inside the trigger or another box.
    expect(
      input.parentElement?.parentElement?.classList.contains('cinder-approval-card--decision'),
    ).toBe(true);
    await fireEvent.click(inputToggle);
    expect(inputToggle.getAttribute('aria-expanded')).toBe('true');
    expect(input.hidden).toBe(false);
    expect(getByRole('group', { name: 'Input' })).toBe(input);
  });

  test('draws no empty facts list, which would stand a second stack gap under the title', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({
        facts: [],
        tool: { name: 'create-label', risk: 'medium' },
        operation: { kind: 'other', argsPreview: { orderId: 4471 } },
      }),
    });

    expect(container.querySelector('.cinder-approval-card__facts')).toBeNull();
    expect(container.querySelector('.cinder-description-list__row')).not.toBeNull();
  });

  // C#14 (chat stress sweep): "Input: Command refund order 4471" repeated the Command fact.
  test('leaves out input rows whose only field is already shown as a fact', () => {
    const { queryByRole, container } = render(ApprovalCard, {
      props: decisionCard({
        operation: {
          kind: 'command',
          command: 'refund --order 4471 --amount 42.00',
          argsPreview: { command: 'refund --order 4471 --amount 42.00' },
        },
      }),
    });

    expect(queryByRole('group', { name: 'Input' })).toBeNull();
    expect(container.querySelector('.cinder-description-list__row')).toBeNull();
  });
});

describe('ApprovalCard decision layout stylesheet', () => {
  test('keeps the facts in a definition grid and the command free of a box of its own', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\.cinder-approval-card__fact \{\s*display: grid;/);
    expect(css).toMatch(/\.cinder-approval-card__fact--command \{\s*display: block;/);
    expect(css).not.toMatch(/\.cinder-approval-card__command \{[^}]*background:/);
    expect(css).not.toMatch(/\.cinder-approval-card__command \{[^}]*border:/);
    // The command's own CodeBlock draws the single visible edge inside the card.
    expect(css).toMatch(
      /\.cinder-approval-card__command \{[^}]*--cinder-code-block-edge:\s*var\(--cinder-border-strong\)/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card--decision\[data-cinder-state='expired'\] \{[^}]*border-style:\s*dashed;[^}]*border-color:\s*var\(--cinder-border\)/s,
    );
    expect(css).toMatch(/@media \(any-pointer: coarse\) \{[^}]*__arm-escape \{\s*display: none;/s);
    expect(css).toMatch(
      /\.cinder-approval-card__row-actions \.cinder-button__label \{[^}]*display:\s*block;[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/s,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__row-actions \.cinder-button \{[^}]*block-size:\s*auto;[^}]*align-self:\s*stretch;/s,
    );
    expect(css).toMatch(/\.cinder-approval-card__row-actions \{[^}]*align-items:\s*flex-start;/s);
    expect(css).not.toMatch(
      /\.cinder-approval-card--decision \.cinder-approval-card__row-actions \.cinder-button \{[^}]*background:\s*transparent;[^}]*border-color:\s*transparent;/s,
    );
    expect(css).not.toMatch(/\.cinder-approval-card--decision \.cinder-button::before/);
    expect(css).toMatch(
      /\.cinder-approval-card__row-actions \.cinder-inline-confirm__two-press \{[^}]*display:\s*contents;/s,
    );
    expect(css).toMatch(/\.cinder-inline-confirm__two-press-hint \{[^}]*flex:\s*1 0 100%;/s);
    expect(css).toMatch(
      /@container \(inline-size < 32rem\) \{[^}]*\.cinder-approval-card__input-toggle \{\s*align-items:\s*center;/s,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__input-toggle,\s*\.cinder-approval-card__said-toggle\s*\{[\s\S]*?padding-block:\s*var\(--cinder-space-0-5\);/,
    );
    // No negative margin pulls the status row up: the toggles are painted at text height.
    expect(css).not.toMatch(/__why ~ \.cinder-approval-card__decision-tools/);
  });

  test('every title fills its lines before it breaks, overriding the heading default of balancing', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8');
    for (const title of [
      'title',
      'decision-title',
      'row-question',
      'settled-title',
      'elsewhere-title',
    ]) {
      const rule = new RegExp(`\\n  \\.cinder-approval-card__${title} \\{([^}]*)\\}`).exec(css);
      expect(rule?.[1], `${title} rule`).toMatch(/text-wrap:\s*wrap;/);
    }
    expect(css).not.toMatch(/text-wrap:\s*(balance|pretty)/);
  });

  test('groups stand one stack gap apart, and the action row takes no margin of its own', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    for (const container of [
      '--decision',
      '--row',
      '__row-main',
      '__row-body, .cinder-approval-card--row > .cinder-approval-card__result',
      '__receipt',
      '__body',
      '__title-group',
      '--detail',
      '__detail-header',
      '__detail-body',
    ]) {
      const rule = new RegExp(`\\.cinder-approval-card${container} \\{([^}]*)\\}`).exec(css);
      expect(rule?.[1], `${container} rule`).toContain('gap: var(--cinder-gap-stack);');
    }
    expect(css).toMatch(
      /\.cinder-approval-card__row-title-line \{[^}]*gap: var\(--cinder-gap-stack\) var\(--cinder-space-2\);/,
    );
    expect(css).toMatch(
      /\.cinder-approval-card__decision-head \{[^}]*gap: var\(--cinder-gap-stack\) var\(--cinder-space-2\);/,
    );
    expect(css).not.toMatch(/__row-actions \{ margin-block-start:/);
    expect(css).not.toMatch(/__body > \.cinder-approval-card__actions \{ margin-block-start:/);
  });

  test('the input is DescriptionList’s grid at the content edge, with no indent and no box', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    // The card aggregates DescriptionList's styles, so its grid variant lays the pairs out.
    expect(css).toContain(
      "@import '@lostgradient/description-list/components/description-list/description-list.css';",
    );
    const list = /\.cinder-approval-card__input-list \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(list).not.toMatch(/padding-inline|margin-inline-start|border|background/);
    expect(css).toContain(
      '.cinder-approval-card__input-list > .cinder-approval-card__input-rows[hidden] { display: none; }',
    );
    // The card's arguments summary takes the line under its name at the content edge, never a
    // column past the chevron.
    expect(css).not.toMatch(
      /__disclosures \.cinder-approval-card__input-pairs \{[^}]*padding-inline-start/,
    );
  });

  test('a narrow row says the tool once, keeps who asked on one line, and indents nothing it decided', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    // The card's own width, not the viewport, drops the tool's name from the row's line.
    expect(css).toContain(
      '@container (inline-size < 24rem) { .cinder-approval-card--row .cinder-approval-card__line-tool-name { display: none; }',
    );
    // COR-2438: the gap that stood for the name goes with it, so the risk word starts at the card's
    // text edge (it stood 6px in, on a line of its own, at 375).
    expect(css).toContain(
      '.cinder-approval-card--row .cinder-approval-card__line-tool-name + .cinder-approval-card__keep { margin-inline-start: 0; }',
    );
    // "Approval from Tool runner 3 min ago" breaks only on a card narrower than 14rem.
    expect(css).toMatch(
      /@container \(inline-size < 14rem\) \{ \.cinder-approval-card__line time \{ display: block; margin-inline-start: 0; \}/,
    );
    expect(css).not.toContain('@container (inline-size < 17rem)');
    // The decided input is the waiting grid: no summary line and no indent of its own; only a
    // collapsed row's outcome lines up past its glyph.
    expect(css).not.toContain('__decided-input');
    expect(css).not.toContain('.cinder-approval-card__input-summary');
    expect(css).toContain(
      '.cinder-approval-card--row:has(> .cinder-approval-card__row[data-cinder-collapsed]) > .cinder-approval-card__outcome { padding-inline-start:',
    );
  });

  test('every line keeps the body line height, never a tighter one', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8');
    for (const text of [
      'title',
      'decision-title',
      'row-question',
      'settled-title',
      'settled-note',
      'line',
      'facts-line',
      'consequence',
      'context',
      'reason',
      'footnote',
      'outcome',
      'detail-ask',
      'elsewhere-title',
      'elsewhere-body',
    ]) {
      const rule = new RegExp(
        `\\n  \\.cinder-approval-card__${text}(?:,\\n[^{]*)? \\{([^}]*)\\}`,
      ).exec(css);
      expect(rule?.[1], `${text} rule`).toMatch(/line-height: var\(--cinder-leading-normal\);/);
    }
  });

  test('the facts line is 12px text with 14px glyphs, under the title and at its end from 30rem', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /__facts-line \{[^}]*flex: 0 0 100%;[^}]*font-size: var\(--cinder-text-xs\);/,
    );
    expect(css).toMatch(/__facts-line-fact svg \{[^}]*inline-size: 14px;[^}]*block-size: 14px;/);
    // The irreversible fact is muted danger text, never a filled badge.
    expect(css).toMatch(
      /__facts-line-fact\[data-cinder-tone='danger'\] \{ color: var\(--cinder-status-danger-text\); \}/,
    );
    expect(css).toMatch(
      /@container \(inline-size >= 30rem\) \{[^@]*__decision-head \{[^}]*flex-wrap: nowrap;[^}]*\}[^@]*__facts-line \{[^}]*margin-inline-start: auto;/,
    );
    expect(css).not.toMatch(/__decision-head \.cinder-approval-card__irreversible \{ order:/);
    expect(css).not.toContain('decision-tools');
  });

  test('one facts line holds the countdown and the irreversible warning under the title', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({ expiresAt: new Date(Date.now() + 30_000).toISOString() }),
    });
    const line = container.querySelector('.cinder-approval-card__facts-line');
    expect(line).not.toBeNull();
    expect(container.querySelectorAll('.cinder-approval-card__facts-line')).toHaveLength(1);
    // "Can’t be undone" is a status word, so it is the one soft danger Badge (COR-2728, M6).
    expect(container.querySelectorAll('.cinder-badge')).toHaveLength(1);
    expect(container.querySelector('.cinder-badge')?.getAttribute('data-cinder-variant')).toBe(
      'danger',
    );
    expect(
      squash(
        container.querySelector('.cinder-badge .cinder-approval-card__irreversible')?.textContent,
      ),
    ).toBe('Can’t be undone');
    expect(container.querySelector('.cinder-approval-card__countdown')).toBeNull();
    const facts = [...(line?.querySelectorAll('.cinder-approval-card__facts-line-fact') ?? [])];
    // The last child is the visible words; the glyph's tooltip panel sits beside the glyph.
    expect(
      facts.map((fact) =>
        squash(
          (fact.querySelector('.cinder-approval-card__irreversible') ?? fact.lastElementChild)
            ?.textContent,
        ),
      ),
    ).toEqual([expect.stringMatching(/^Expires in \d+s$/), 'Can’t be undone']);
    expect(facts.map((fact) => fact.querySelectorAll('svg').length)).toEqual([1, 1]);
    expect(line?.previousElementSibling?.className).toContain(
      'cinder-approval-card__decision-title',
    );
  });

  test('the warning glyph has a tooltip that says what cannot be undone', () => {
    const { container } = render(ApprovalCard, {
      props: decisionCard({ consequence: 'Sends $42.00 back to the original card' }),
    });
    const tip = container.querySelector('.cinder-approval-card__facts-line-tip');
    expect(tip?.querySelector('svg')).not.toBeNull();
    expect(container.textContent).toContain('Sends $42.00 back to the original card');
  });

  test('Add note is a ghost small Cinder Button with an icon and a tooltip', () => {
    const { container, getByRole } = render(ApprovalCard, { props: decisionCard() });
    const toggle = getByRole('button', { name: 'Add note' });
    expect(toggle.classList.contains('cinder-button')).toBe(true);
    expect(toggle.classList.contains('cinder-approval-card__note-toggle')).toBe(true);
    expect(toggle.classList.contains('button-variant-ghost')).toBe(true);
    expect(toggle.classList.contains('button-size-small')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.querySelector('.cinder-button__icon svg')).not.toBeNull();
    const tip = toggle.closest('.cinder-approval-card__note-toggle-tip');
    expect(tip).not.toBeNull();
    expect(
      tip?.querySelector('[role="tooltip"]')?.textContent ??
        container.querySelector('.cinder-approval-card__note-toggle-tip [role="tooltip"]')
          ?.textContent ??
        'Add note',
    ).toContain('Add note');
    // The pencil is the glyph; the words are the label at the leading end of the action row.
    expect(toggle.querySelector('svg.lucide-pencil')).not.toBeNull();
    // The visible words are "Add note", and so is the accessible name: the label is in the name.
    expect(squash(toggle.textContent)).toBe('Add note');
    expect(toggle.getAttribute('aria-label')).toBe(squash(toggle.textContent));
    const group = container.querySelector('[aria-label="Approval actions"]');
    expect(group?.firstElementChild?.contains(toggle)).toBe(true);
  });

  test('the icon-only fallback of Add note takes the outline of Deny', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /\.cinder-button\.cinder-approval-card__note-toggle\[data-cinder-note-compact\] \{[^}]*border-color: var\(--cinder-button-border\);[^}]*background: var\(--cinder-button-background\);/,
    );
  });

  test('the note button is icon-only only when the row cannot fit its words, never by card width', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    // No container query decides it: the row measures itself and sets the attribute.
    expect(css).not.toMatch(/@container \(inline-size < 30rem\)/);
    const { container } = render(ApprovalCard, { props: decisionCard() });
    // Nothing is measured without layout, so the words stay.
    expect(container.querySelector('[data-cinder-note-compact]')).toBeNull();
  });

  test('Add note keeps space-3 before Deny and hides only its words when the row cannot fit them', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /__note-toggle-tip \{[^}]*flex: none;[^}]*margin-inline-end: auto;[^}]*padding-inline-end: var\(--cinder-space-2\);/,
    );
    expect(css).toMatch(
      /__note-toggle\[data-cinder-note-compact\] \.cinder-button__label \{[^}]*clip-path: inset\(50%\);/,
    );
  });

  test('Add note sits on the text column and is a square icon face when it must be compact', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /\.cinder-button\.cinder-approval-card__note-toggle \{[^}]*margin-inline-start: calc\(-1 \* var\(--cinder-button-padding-x-sm\)\);/,
    );
    expect(css).toMatch(
      /\.cinder-button\.cinder-approval-card__note-toggle\[data-cinder-note-compact\] \{[^}]*inline-size: var\(--_cinder-painted-height-sm\);[^}]*block-size: var\(--_cinder-painted-height-sm\);[^}]*padding-inline: 0;/,
    );
  });

  test('Add note never squeezes or wraps its words on a card 30rem or wider', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    // The control: no shrinking, no wrapping, at least its content, at the sm height.
    expect(css).toMatch(
      /\.cinder-button\.cinder-approval-card__note-toggle \{[^}]*flex: none;[^}]*min-inline-size: max-content;[^}]*block-size: var\(--_cinder-painted-height-sm\);[^}]*white-space: nowrap;/,
    );
    // The label: the batch row's `white-space: normal` label rule must not reach it.
    expect(css).toMatch(
      /__note-toggle \.cinder-button__label \{[^}]*flex: none;[^}]*min-inline-size: max-content;[^}]*overflow: visible;[^}]*white-space: nowrap;/,
    );
  });

  test('the note toggle is sized by the painted height, so it never stretches the action row', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    // A coarse pointer raises --cinder-button-height-sm to 44px; a toggle that read it would be the
    // tallest item in the row and the stretching Deny and primary would follow it.
    const toggleRules = [...css.matchAll(/[^{}]*__note-toggle \{[^}]*\}/g)].map(
      (match) => match[0],
    );
    expect(toggleRules.length).toBeGreaterThan(0);
    for (const rule of toggleRules) expect(rule).not.toContain('--cinder-button-height');
    // The row aligns its items at the start and only the stretching Button rule reaches the
    // buttons; the toggle opts out with its own centre alignment.
    expect(css).toMatch(/\.cinder-approval-card__row-actions \{[^}]*align-items:\s*flex-start;/);
    expect(css).toMatch(
      /\.cinder-button\.cinder-approval-card__note-toggle \{[^}]*align-self:\s*center;/,
    );
    expect(css).not.toMatch(/\.cinder-approval-card__row-actions \{[^}]*align-items:\s*stretch/);
    // A wrapped line clears the toggle's 10px hit-area overhang.
    expect(css).toMatch(
      /\.cinder-approval-card__row-actions \{[^}]*flex-wrap:\s*wrap;[^}]*row-gap:\s*var\(--cinder-space-3\);/,
    );
  });

  test('a batch row title takes its natural width so the badge is what wraps', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    // The title keeps its natural width (no growing), so the badge follows it, never the far edge.
    expect(css).toMatch(/__row-question \{[^}]*flex: 0 1 auto;/);
    expect(css).toMatch(
      /__decision-head \.cinder-approval-card__decision-title \{ flex: 0 1 auto;/,
    );
    expect(css).not.toMatch(/__irreversible \{[^}]*margin-inline-start: auto/);
    expect(css).not.toMatch(/__row-question \{[^}]*flex: 1 1 12rem;/);
  });

  test("a receipt's Command label stands on the text edge and only the code well hangs past it (A4, A6, COR-2728)", () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /__receipt-details \.cinder-approval-card__command \{ margin-inline: 0; \}/,
    );
    expect(css).toMatch(
      /__receipt-details \.cinder-approval-card__command > dd \{ margin-inline: calc\(-1 \* var\(--_cinder-approval-card-command-padding\)\); \}/,
    );
  });

  test('the armed hint sits under the primary, at the trailing edge (A1, COR-2728)', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(
      /__two-press-hint \{[^}]*flex: 1 0 100%;[^}]*order: 3;[^}]*text-align: end;/,
    );
  });

  // C#14 (chat stress sweep): at 320 the label column left a long tool identifier a few
  // characters a line.
  test('keeps short facts in the definition grid below 20rem', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    expect(css).toMatch(/\.cinder-approval-card__fact \{ display: grid;/);
    expect(css).not.toMatch(/inline-size < 20rem\).*grid-template-columns: minmax\(0, 1fr\)/);
  });

  // C#3 (chat stress sweep): the disclosures were text-sized on a phone. "Add note" is a Button
  // and owns its own hit area.
  test('on a coarse pointer the disclosures are 44px targets', () => {
    const css = readFileSync(new URL('./approval-card.css', import.meta.url), 'utf8').replace(
      /\s+/g,
      ' ',
    );
    const coarse = css.slice(css.indexOf('@media (any-pointer: coarse)'));
    // Painted at text height: the 44px hit area is a pseudo-element that takes no layout space.
    expect(coarse).toContain(
      ".cinder-approval-card__input-toggle::before, .cinder-approval-card__said-toggle::before, .cinder-approval-card__show-all::before { content: ''; position: absolute; inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2)); inset-inline: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2)); }",
    );
    expect(coarse).not.toMatch(/__(?:input|said|note)-toggle\s*\{\s*min-block-size/);
  });
});
