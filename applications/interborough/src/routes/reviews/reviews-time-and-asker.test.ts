/**
 * What an open approval says of its time and of who asks: how long it has waited beside how long is
 * left, counted while the page is open, when it expired once it has, that a remote agent asks, and
 * where a note goes. The clocks are fake, so no case waits for one.
 */
import { stubPrototypeMethod } from '@lostgradient/testing';
import { HttpClient } from '@lostgradient/weft';
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from 'bun:test';
import { Window } from 'happy-dom';

import { toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import type { BureauToolApproval } from '~/src/lib/bureau-reviews.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { settle, until } from '~/src/lib/fake-timers.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';
import Harness from './reviews-shell.test-harness.svelte';

const NOW = new Date('2026-11-04T17:00:00.000Z').getTime();
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const LIFETIME = 24 * HOUR;

let stub: BureauWorldStub | undefined;
let restoreMeasure: (() => void) | undefined;

beforeAll(async () => {
  await import('./index.svelte');
});

beforeEach(() => {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  cleanup();
  restoreMeasure?.();
  restoreMeasure = undefined;
  stub?.restore();
  stub = undefined;
  jest.useRealTimers();
});

/** An approval with `left` of its 24 hours to go. */
function approval(left: number, overrides: Partial<BureauToolApproval> = {}): BureauToolApproval {
  const base = toolApprovalFixture();
  if (base.approval.action.type !== 'approval') throw new Error('expected an approval action');
  return {
    ...base,
    agentName: 'researcher',
    requestedAt: NOW - (LIFETIME - left),
    approval: {
      ...base.approval,
      action: { ...base.approval.action, expiresAt: new Date(NOW + left).toISOString() },
    },
    ...overrides,
  };
}

/** Opens `review` with the page `width` wide; ListDetail measures itself and happy-dom has no layout. */
async function openReview(review: BureauToolApproval, width = 1280, tab = 'waiting') {
  restoreMeasure = stubPrototypeMethod(
    HTMLElement.prototype,
    'getBoundingClientRect',
    () =>
      ({ width, height: 800, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 800 }) as DOMRect,
  );
  stub = installBureauWorld(emptyBureauWorld({ reviews: [review] }));
  router.navigate(`/reviews?tab=${tab}&review=${encodeURIComponent(`bureau:${review.id}`)}`, {
    replace: true,
  });
  const view = render(Harness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: AUTHORIZATION_SCOPES,
    },
  } as never);
  await until(() =>
    expect(view.container.querySelector(`[data-review="${review.id}"]`)).not.toBeNull(),
  );
  return view;
}

const textOf = (element: Element | null | undefined): string =>
  (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
const lineOf = (container: Element): string =>
  textOf(container.querySelector('.cinder-approval-card__detail-context')).toLowerCase();
const paneOf = (container: Element): Element | null =>
  container.querySelector('.ib-reviews__detail [data-kind="tool-approval"]');
const rowOf = (container: Element): Element | null => container.querySelector('[data-review-row]');

describe('the time an open approval has', () => {
  for (const width of [320, 1280]) {
    for (const [left, waited, words] of [
      [23 * HOUR, 'waiting 1 h', 'expires in 23 h'],
      [59 * MINUTE, 'waiting 23 h', 'expires in 59 min'],
      [12 * SECOND, 'waiting 23 h', 'expires in 12 s'],
    ] as const) {
      test(`reads "${waited}" and "${words}" at ${width} pixels`, async () => {
        const { container } = await openReview(approval(left), width);
        expect(lineOf(container)).toContain(`${waited} ${words}`);
      });
    }

    test(`says once when it expired, and not that it waits, at ${width} pixels`, async () => {
      const { container } = await openReview(approval(-5 * MINUTE), width);
      const pane = paneOf(container);
      const text = textOf(pane);
      expect(text).toContain('Expired');
      expect(text.match(/expired at \d/g)).toHaveLength(1);
      expect(pane?.querySelector('.chat-approval-time') ?? null).toBeNull();
      expect(text.toLowerCase()).not.toContain('waiting');
      expect(text).not.toContain('Expires');
      expect(pane?.querySelector('button[data-cinder-approval-approve]') ?? null).toBeNull();
    });
  }

  test('counts both while the page is open, through its end', async () => {
    const { container } = await openReview(approval(HOUR + 30 * SECOND));
    expect(lineOf(container)).toContain('waiting 22 h expires in 1 h');
    expect(textOf(rowOf(container))).toContain('22 h');

    jest.advanceTimersByTime(30 * SECOND);
    await until(() => expect(lineOf(container)).toContain('waiting 23 h expires in 1 h'));
    jest.advanceTimersByTime(30 * SECOND);
    await until(() => expect(lineOf(container)).toContain('waiting 23 h expires in 59 min'));
    expect(textOf(rowOf(container))).toContain('Expires in 59 min');

    // The clock sets its next turn as each one lands, so the last turn comes after the jump.
    jest.advanceTimersByTime(HOUR);
    await settle();
    jest.advanceTimersByTime(SECOND);
    await until(() => expect(textOf(rowOf(container))).toContain('Expired'));
    expect(textOf(rowOf(container))).not.toContain('Waiting on you');
    expect(lineOf(container)).not.toContain('waiting');
    expect(lineOf(container)).not.toContain('expires');
  });
});

describe('a row of the waiting list', () => {
  test('shows how long is left in place of its age under an hour', async () => {
    const { container } = await openReview(approval(10 * MINUTE));
    const expires = rowOf(container)?.querySelector('.ib-review-row__expires');
    expect(textOf(expires)).toBe('Expires in 10 min');
    expect(textOf(rowOf(container))).not.toContain('23 h');
  });

  test('shows its age while an hour or more is left', async () => {
    const { container } = await openReview(approval(HOUR));
    expect(rowOf(container)?.querySelector('.ib-review-row__expires') ?? null).toBeNull();
    expect(textOf(rowOf(container))).toContain('23 h');
  });
});

describe('an approval a remote agent asks for', () => {
  const FORM =
    'Saved with your decision. After a denial, the agent reads it only if the caller writes again.';
  const label = (container: Element): string =>
    textOf(container.querySelector('.cinder-approval-card__detail-eyebrow'));

  test('is labeled so, and its sentence sets those words apart', async () => {
    const { container } = await openReview(approval(HOUR, { caller: {} }));
    expect(label(container)).toBe('Tool approval for a remote agent');
    expect(textOf(container.querySelector('.ib-review-source__remote'))).toBe('for a remote agent');
    expect(textOf(paneOf(container))).toContain(FORM);
  });

  test('is a tool approval alone when a person began the run', async () => {
    const { container } = await openReview(approval(HOUR));
    expect(label(container)).toBe('Tool approval');
    expect(container.querySelector('.ib-review-source__remote')).toBeNull();
    expect(textOf(paneOf(container))).toContain(
      'Saved with your decision. If you deny, the agent reads it as the reason.',
    );
  });

  test('says when its agent reads the note, once denied', async () => {
    const { container } = await openReview(
      approval(HOUR, {
        caller: {},
        status: 'denied',
        resolution: {
          decision: 'deny',
          decidedBy: 'tester',
          decidedAt: NOW - MINUTE,
          reason: 'Wholesale order.',
        },
      }),
      1280,
      'done',
    );
    expect(textOf(paneOf(container))).toContain(
      'Wholesale order. The agent reads it if the caller writes again.',
    );
  });

  test('names who else approved it, and shows no identifier', async () => {
    const { container } = await openReview(
      approval(HOUR, {
        caller: {},
        status: 'approved',
        resolution: {
          decision: 'approve',
          decidedBy: 'owner:priya',
          decidedByName: 'Priya',
          decidedAt: NOW - MINUTE,
        },
      }),
      1280,
      'done',
    );
    expect(textOf(paneOf(container))).toContain('Approved by Priya');
    expect(container.textContent).not.toContain('owner:priya');
  });

  test('says only that the note was saved, once approved', async () => {
    const { container } = await openReview(
      approval(HOUR, {
        caller: {},
        status: 'approved',
        resolution: {
          decision: 'approve',
          decidedBy: 'tester',
          decidedAt: NOW - MINUTE,
          reason: 'Fine by me.',
        },
      }),
      1280,
      'done',
    );
    expect(textOf(paneOf(container))).toContain('Fine by me. Saved with your decision.');
  });
});
