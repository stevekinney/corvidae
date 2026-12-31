/// <reference lib="dom" />
import { afterEach, describe, expect, jest, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { createRawSnippet, flushSync } from 'svelte';

import type { ApprovalCardProps } from './approval-card.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: ApprovalCard } = await import('./approval-card.svelte');

const NOW = new Date('2026-06-18T12:00:00.000Z');
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  document.body.replaceChildren();
});

function detailCard(overrides: Partial<ApprovalCardProps> = {}): ApprovalCardProps {
  return {
    layout: 'detail',
    question: 'Refund order 4471 for $42.00?',
    tool: { name: 'issue-refund', label: 'Issue refund', risk: 'high' },
    operation: { kind: 'other', argsPreview: { orderId: 4471 } },
    policyVersion: 'policy-2026-06',
    idempotencyKey: 'detail-key',
    state: 'pending',
    onResolve: () => undefined,
    ...overrides,
  };
}

function textOf(container: Element): string {
  return (container.textContent ?? '').replace(/\s+/g, ' ').trim();
}

const waited = createRawSnippet(() => ({ render: () => '<p>Waiting 23 h</p>' }));

describe('the time left on the detail page', () => {
  for (const [left, words] of [
    [23 * HOUR, 'Expires in 23 h'],
    [59 * MINUTE, 'Expires in 59 min'],
    [90 * SECOND, 'Expires in 1 min'],
    [12 * SECOND, 'Expires in 12 s'],
  ] as const) {
    test(`reads "${words}" beside the context`, () => {
      jest.useFakeTimers({ now: NOW });
      const { container } = render(ApprovalCard, {
        props: detailCard({
          context: waited,
          expiresAt: new Date(NOW.getTime() + left).toISOString(),
        }),
      });
      const line = container.querySelector('.cinder-approval-card__detail-context');
      expect(line === null ? '' : textOf(line)).toBe(`Waiting 23 h ${words}`);
    });
  }

  test('follows how long the card says the request has waited when there is no context', () => {
    jest.useFakeTimers({ now: NOW });
    const { container } = render(ApprovalCard, {
      props: detailCard({
        source: 'Tool runner',
        requestedAt: new Date(NOW.getTime() - 4 * MINUTE),
        now: NOW,
        expiresAt: new Date(NOW.getTime() + 10 * MINUTE).toISOString(),
      }),
    });
    const line = container.querySelector('.cinder-approval-card__detail-ask');
    expect(line === null ? '' : textOf(line)).toBe(
      'Asked by Tool runner waiting 4 min Expires in 10 min',
    );
  });

  test('counts down while the page is open, and then says once when it expired', () => {
    jest.useFakeTimers({ now: NOW });
    const { container } = render(ApprovalCard, {
      props: detailCard({
        context: waited,
        expiresAt: new Date(NOW.getTime() + 2 * SECOND).toISOString(),
      }),
    });
    expect(textOf(container)).toContain('Expires in 2 s');
    jest.advanceTimersByTime(SECOND);
    flushSync();
    expect(textOf(container)).toContain('Expires in 1 s');
    jest.advanceTimersByTime(SECOND);
    flushSync();
    expect(textOf(container)).not.toContain('Expires in');
    expect(textOf(container).match(/12:00/g)).toHaveLength(1);
  });

  test('says nothing of the time for a request that sets none', () => {
    const { container } = render(ApprovalCard, { props: detailCard({ context: waited }) });
    expect(textOf(container)).not.toContain('Expires');
  });
});

describe('what the host says of a note', () => {
  test('replaces the words under the field', () => {
    const { container } = render(ApprovalCard, {
      props: detailCard({ noteInitiallyOpen: true, noteDescription: 'Kept with the record.' }),
    });
    expect(textOf(container)).toContain('Kept with the record.');
    expect(textOf(container)).not.toContain('Saved with your decision.');
  });

  for (const layout of ['decision', 'row', 'card'] as const) {
    test(`replaces the words under the field of the ${layout} layout`, async () => {
      const own = 'Saved with your decision. If you deny, the agent reads it as the reason.';
      const { container, getByRole, rerender } = render(ApprovalCard, {
        props: detailCard({ layout }),
      });
      await fireEvent.click(getByRole('button', { name: 'Add note' }));
      expect(textOf(container)).toContain(own);

      await rerender({ noteDescription: 'Kept with the record.' });

      expect(textOf(container)).toContain('Kept with the record.');
      expect(textOf(container)).not.toContain(own);
    });
  }

  test('replaces the words after the note of a decided approval', () => {
    const { container } = render(ApprovalCard, {
      props: detailCard({
        state: 'denied',
        decidedBy: 'you',
        decidedAt: NOW,
        decisionNote: 'Wholesale order.',
        decisionNoteCaption: 'Kept with the record.',
      }),
    });
    expect(textOf(container)).toContain('Wholesale order. Kept with the record.');
    expect(textOf(container)).not.toContain('Sent to the agent as the reason.');
  });
});
