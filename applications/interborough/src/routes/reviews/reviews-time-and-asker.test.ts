/**
 * What an open approval says of its time and of who asks: how long it has waited beside how long is
 * left, counted while the page is open, when it expired once it has, that a remote agent asks, and
 * where a note goes. The clocks are fake, so no case waits for one.
 */
import { stubPrototypeMethod } from '@lostgradient/testing';
import { HttpClient } from '@lostgradient/weft';
import type { QueryClient } from '@tanstack/svelte-query';
import { cleanup, render, within } from '@testing-library/svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from 'bun:test';
import { Window } from 'happy-dom';

import { toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import type { BureauToolApproval } from '~/src/lib/bureau-reviews.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { until } from '~/src/lib/fake-timers.test-support.ts';
import { clockTime } from '~/src/lib/format/clock.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';
import { NO_LONGER_WAITING_LINGER_MILLISECONDS } from './review-items.ts';
import Harness from './reviews-shell.test-harness.svelte';

const NOW = new Date('2026-11-04T17:00:00.000Z').getTime();
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const LIFETIME = 24 * HOUR;

let stub: BureauWorldStub | undefined;
let restoreMeasure: (() => void) | undefined;
/** The queries of the page that is open. */
let queries: QueryClient | undefined;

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

/**
 * Opens the address of `review` while the Bureau holds `reviews`, with the page `width` wide;
 * ListDetail measures itself and happy-dom has no layout.
 */
function openAddress(
  review: BureauToolApproval,
  reviews: BureauToolApproval[],
  width: number,
  tab = 'waiting',
) {
  restoreMeasure = stubPrototypeMethod(
    HTMLElement.prototype,
    'getBoundingClientRect',
    () =>
      ({ width, height: 800, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 800 }) as DOMRect,
  );
  stub = installBureauWorld(emptyBureauWorld({ reviews }));
  router.navigate(`/reviews?tab=${tab}&review=${encodeURIComponent(`bureau:${review.id}`)}`, {
    replace: true,
  });
  return render(Harness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: AUTHORIZATION_SCOPES,
      onQueryClient: (client: QueryClient) => (queries = client),
    },
  } as never);
}

/** Opens `review`, beside `others`, and waits until its pane is drawn. */
async function openReview(
  review: BureauToolApproval,
  width = 1280,
  tab = 'waiting',
  others: BureauToolApproval[] = [],
) {
  const view = openAddress(review, [review, ...others], width, tab);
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
const goneIn = (container: Element): string =>
  textOf(container.querySelector('[data-testid="review-gone"]'));
/** What the place of an approval says that had an hour and 30 seconds left at {@link NOW}. */
const RAN_OUT = 'It expired at 6:00 PM UTC, so you don’t need to do anything.';
/** What it says of one that the Bureau has not said expired. */
const NO_LONGER_WAITING = 'No longer waiting. It was answered or canceled, or it expired,';
const rowOf = (container: Element): Element | null => container.querySelector('[data-review-row]');
/** Whether the Waiting segment counts `count`. */
const counts = (container: HTMLElement, count: number): boolean =>
  within(container).queryByRole('radio', {
    name: new RegExp(`^Waiting\\s*,\\s*${String(count)}$`),
  }) !== null;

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
      const expired = approval(-5 * MINUTE, { status: 'expired' });
      const { container } = await openReview(expired, width, 'done');
      const pane = paneOf(container);
      const text = textOf(pane);
      expect(text).toContain('Expired');
      expect(text).toEndWith('Nothing was refunded. 4:55 PM');
      expect(text.toLowerCase()).not.toContain('waiting');
      expect(text).not.toContain('Expires');
      expect(pane?.querySelector('button[data-cinder-approval-approve]') ?? null).toBeNull();
    });

    test(`says in one sentence when it expired, at ${width} pixels`, async () => {
      const expired = approval(-5 * MINUTE, { status: 'expired' });
      const call = { ...expired.approval, toolName: 'send-email' };
      const action = { ...call.action, message: 'Send the summary?', consequence: undefined };
      const { container } = await openReview(
        { ...expired, approval: { ...call, action } } as BureauToolApproval,
        width,
        'done',
      );
      const text = textOf(paneOf(container));
      expect(text.match(/This approval expired at 4:55 PM \w+\./g)).toHaveLength(1);
    });

    for (const [listed, reviews] of [
      ['the list still holds', [approval(-5 * MINUTE)]],
      ['the list has let go of', []],
    ] as const) {
      test(`says at its address what became of one ${listed}, at ${width} pixels`, async () => {
        const { container } = openAddress(approval(-5 * MINUTE), [...reviews], width);
        await until(() =>
          expect(textOf(container.querySelector('[data-testid="review-gone"]'))).toContain(
            'No longer waiting. It was answered or canceled, or it expired, so you don’t need to do anything.',
          ),
        );
        expect(rowOf(container)).toBeNull();
        expect(paneOf(container)).toBeNull();
      });
    }
  }

  test('counts both while the page is open, and at its end leaves the list and its count', async () => {
    const ending = approval(HOUR + 30 * SECOND);
    const { container } = await openReview(ending, 1280, 'waiting', [
      approval(5 * HOUR, { id: 'approval:run-later:call-1', runId: 'run-later' }),
    ]);
    const answer = Promise.withResolvers<void>();
    stub?.on('bureau.reviews.get', async () => {
      await answer.promise;
      return { ...ending, status: 'expired' };
    });
    expect(counts(container, 2)).toBe(true);
    expect(lineOf(container)).toContain('waiting 22 h expires in 1 h');
    expect(textOf(rowOf(container))).toContain('22 h');

    jest.advanceTimersByTime(30 * SECOND);
    await until(() => expect(lineOf(container)).toContain('waiting 23 h expires in 1 h'));
    jest.advanceTimersByTime(30 * SECOND);
    await until(() => expect(lineOf(container)).toContain('waiting 23 h expires in 59 min'));
    expect(textOf(rowOf(container))).toContain('Expires in 59 min');

    jest.advanceTimersByTime(HOUR - 30 * SECOND);
    // The Bureau still lists it, and the page does not count it.
    await until(() => expect(counts(container, 1)).toBe(true));
    // Nor does the badge in the navigation, which reads the same list.
    expect(within(container).getByRole('link', { name: 'Reviews, 1 need you' })).not.toBeNull();
    // Its row stays a moment, muted, with no countdown, and its place says what became of it.
    expect(textOf(rowOf(container))).toContain('No longer waiting');
    expect(textOf(rowOf(container))).not.toContain('Waiting on you');
    expect(rowOf(container)?.querySelector('.ib-review-row__expires') ?? null).toBeNull();
    expect(rowOf(container)?.querySelector('[data-cinder-status="neutral"]')).not.toBeNull();
    expect(paneOf(container)).toBeNull();
    // When it expired is said once the Bureau says that it did, which it is asked once.
    await until(() => expect(stub?.callsTo('bureau.reviews.get')).toHaveLength(1));
    expect(goneIn(container)).toStartWith(NO_LONGER_WAITING);
    answer.resolve();
    await until(() => expect(goneIn(container)).toStartWith(RAN_OUT));

    jest.advanceTimersByTime(NO_LONGER_WAITING_LINGER_MILLISECONDS);
    await until(() => expect(container.querySelectorAll('[data-review-row]')).toHaveLength(1));
    expect(textOf(rowOf(container))).toContain('Waiting on you');
    expect(counts(container, 1)).toBe(true);
    expect(goneIn(container)).toStartWith(RAN_OUT);
    expect(stub?.callsTo('bureau.reviews.get')).toHaveLength(1);
  });

  test('does not say that one answered elsewhere expired, also once its time runs out', async () => {
    const answered = approval(MINUTE);
    const later = approval(5 * HOUR, { id: 'approval:run-later:call-1', runId: 'run-later' });
    const { container } = await openReview(answered, 1280, 'waiting', [later]);
    stub?.on('bureau.reviews.list', () => ({ reviews: [later], nextPageToken: null, total: 1 }));
    void queries?.invalidateQueries();
    await until(() => expect(goneIn(container)).toStartWith(NO_LONGER_WAITING));

    jest.advanceTimersByTime(2 * MINUTE);
    await until(() => expect(container.querySelectorAll('[data-review-row]')).toHaveLength(1));
    expect(goneIn(container)).toStartWith(NO_LONGER_WAITING);
  });

  test('does not say that one answered elsewhere expired, when its time runs out while the page is offline', async () => {
    const answered = approval(MINUTE);
    const later = approval(5 * HOUR, { id: 'approval:run-later:call-1', runId: 'run-later' });
    const { container } = await openReview(answered, 1280, 'waiting', [later]);
    const said = new Set<string>();
    const watch = new MutationObserver(() => said.add(goneIn(container)));
    watch.observe(container, { childList: true, characterData: true, subtree: true });
    let offline = true;
    const online = (answer: unknown) => () => {
      if (offline) throw new TypeError('Failed to fetch');
      return answer;
    };
    const waiting = { reviews: [later], nextPageToken: null, total: 1 };
    stub?.on('bureau.reviews.list', online(waiting));
    stub?.on('bureau.reviews.get', online({ ...answered, status: 'approved' }));

    jest.advanceTimersByTime(MINUTE);
    await until(() => expect(goneIn(container)).not.toBe(''));
    expect(goneIn(container)).toStartWith(NO_LONGER_WAITING);
    await until(() => expect(stub?.callsTo('bureau.reviews.get')).toHaveLength(1));

    offline = false;
    const reads = stub?.callsTo('bureau.reviews.list').length ?? 0;
    void queries?.invalidateQueries();
    await until(() =>
      expect(stub?.callsTo('bureau.reviews.list').length ?? 0).toBeGreaterThan(reads),
    );
    jest.advanceTimersByTime(NO_LONGER_WAITING_LINGER_MILLISECONDS);
    await until(() => expect(container.querySelectorAll('[data-review-row]')).toHaveLength(1));
    expect(goneIn(container)).toStartWith(NO_LONGER_WAITING);
    watch.disconnect();
    expect([...said].filter((words) => words.includes('It expired at'))).toEqual([]);
  });

  for (const status of ['approved', 'canceled', 'pending'] as const) {
    test(`does not say that one the Bureau reads as ${status} expired`, async () => {
      const review = approval(MINUTE);
      const later = approval(5 * HOUR, { id: 'approval:run-later:call-1', runId: 'run-later' });
      const { container } = await openReview(review, 1280, 'waiting', [later]);
      stub?.on('bureau.reviews.get', () => ({ ...review, status }));
      jest.advanceTimersByTime(MINUTE);
      await until(() => expect(stub?.callsTo('bureau.reviews.get')).toHaveLength(1));
      jest.advanceTimersByTime(NO_LONGER_WAITING_LINGER_MILLISECONDS);
      await until(() => expect(container.querySelectorAll('[data-review-row]')).toHaveLength(1));
      expect(goneIn(container)).toStartWith(NO_LONGER_WAITING);
    });
  }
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
  const label = (container: Element): string =>
    textOf(container.querySelector('.cinder-approval-card__detail-eyebrow'));

  test('is labeled so, and its sentence sets those words apart', async () => {
    const { container } = await openReview(approval(HOUR, { caller: {} }));
    expect(label(container)).toBe('Tool approval for a remote agent');
    expect(textOf(container.querySelector('.ib-review-source__outside'))).toBe(
      'for a remote agent',
    );
    expect(textOf(paneOf(container))).toContain('Saved with your decision.');
    expect(textOf(paneOf(container))).not.toContain('the agent reads it');
  });

  test('is a tool approval alone when a person began the run', async () => {
    const { container } = await openReview(approval(HOUR));
    expect(label(container)).toBe('Tool approval');
    expect(container.querySelector('.ib-review-source__outside')).toBeNull();
    expect(textOf(paneOf(container))).toContain(
      'Saved with your decision. If you deny, the agent reads it as the reason.',
    );
  });

  for (const [decision, word] of [
    ['deny', 'denied'],
    ['reject', 'denied'],
    ['approve', 'approved'],
  ] as const) {
    test(`says it is a new request when its task had the same call ${word} (${decision})`, async () => {
      const caller = {
        task: true,
        earlierDecision: { decision, decidedAt: NOW - 16 * MINUTE },
      } as const;
      const { container } = await openReview(approval(HOUR, { caller }));
      const time = clockTime(NOW - 16 * MINUTE);
      expect(textOf(paneOf(container))).toContain(
        `This is a new request. The same call was ${word} today at ${time}.`.replaceAll(
          /\s+/g,
          ' ',
        ),
      );
      expect(textOf(rowOf(container))).toContain('New request');
      expect(textOf(rowOf(container))).not.toContain('Tool approval');
    });
  }

  test('says nothing of a new request when its task asks for the first time', async () => {
    const { container } = await openReview(approval(HOUR, { caller: { task: true } }));
    expect(textOf(container)).not.toContain('new request');
    expect(textOf(rowOf(container))).toContain('Tool approval');
  });

  test('says the note is saved with a denial, on a run of no task', async () => {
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
    expect(textOf(paneOf(container))).toContain('Wholesale order. Saved with your decision.');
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
