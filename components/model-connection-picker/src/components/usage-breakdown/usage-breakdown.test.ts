/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import type { UsageQuantity, UsageRecord } from './usage-breakdown.types.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: UsageBreakdown } = await import('./usage-breakdown.svelte');
const { defaultUsageBreakdownCopy, usageView } = await import('./usage-breakdown.utilities.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** A record with nothing but where it came from; each test adds what it is about. */
function record(overrides: Record<string, unknown> = {}): UsageRecord {
  return { billing: 'api-key', runtime: 'hosted', ...overrides };
}

// Untyped, so a test can hand the component what a careless host might.
function show(usage: unknown, props: Record<string, unknown> = {}) {
  return render(UsageBreakdown, { label: 'Usage', usage, ...props } as never);
}

const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/** The `term: definition` rows of one section, or of the whole breakdown. */
function rows(container: Element, section?: string): string[] {
  const root = section
    ? container.querySelector(`[data-usage-section="${section}"]`)
    : container.querySelector('section');
  return [...(root?.querySelectorAll('dt') ?? [])].map(
    (term) => `${squash(term.textContent)}: ${squash(term.nextElementSibling?.textContent)}`,
  );
}

const texts = (container: Element, selector: string) =>
  [...container.querySelectorAll(selector)].map((element) => squash(element.textContent));

const captions = (container: Element) => texts(container, '[data-usage-caption]');
const reached = (container: Element) => texts(container, '[data-usage-reached]');

function meters(container: Element) {
  return [...container.querySelectorAll('[role="meter"]')].map((meter) => ({
    label: meter.getAttribute('aria-label'),
    text: meter.getAttribute('aria-valuetext'),
    now: Number(meter.getAttribute('aria-valuenow')),
  }));
}

const of = (value: string, unit = 'tokens', quality = 'provider-reported') =>
  ({ quality, value, unit }) as UsageQuantity;
const tokens = (value: string, quality?: string) => of(value, 'tokens', quality);
const dollars = (value: string, currency = 'USD') =>
  ({ quality: 'provider-reported', value, unit: 'currency', currency }) as UsageQuantity;
const paid = (value: unknown, currency = 'USD', quality = 'provider-reported') => ({
  quality,
  value,
  currency,
});
const charged = (...amounts: unknown[]) => ({ kind: 'charged', amounts });
const count = (value: unknown, quality = 'provider-reported') => ({ quality, value });
const counts = {
  input: count('1200'),
  output: count('340'),
  cachedInput: count('1000'),
  reasoning: count('90', 'estimated'),
};
const one = (entry: Record<string, unknown>) => record({ quotas: [{ label: 'Quota', ...entry }] });
const note = 'Figures are as reported unless marked estimated.';

describe('usage breakdown', () => {
  test('a subscription call with an unknown allowance has no bar and no percentage', () => {
    const { container } = show(
      record({ billing: 'plan', tokens: counts, charge: { kind: 'covered-by-plan' } }),
    );

    expect(rows(container, 'tokens')).toEqual([
      'Input: 1,200',
      'Of which cached input: 1,000',
      'Output: 340',
      'Of which reasoning: 90 (estimated)',
    ]);
    expect(rows(container, 'cost')).toEqual(['Charge: Covered by your plan']);
    expect(rows(container, 'quotas')).toEqual(['Remaining: Unknown']);
    expect(meters(container)).toEqual([]);
    expect(container.textContent).not.toContain('%');
  });

  test('parts are drawn in under the figure they belong to', () => {
    const { container } = show(record({ tokens: counts }));
    const lists = [...container.querySelectorAll('[data-usage-section="tokens"] dl')];

    expect(lists.map((list) => list.classList.contains('usage-breakdown__part'))).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });

  test('a stated total is shown as reported and never added up', () => {
    const { container } = show(record({ tokens: { ...counts, total: count('9999') } }));

    expect(rows(container, 'tokens').at(-1)).toBe('Total, as reported: 9,999');
    expect(container.textContent).not.toContain('1,540');
  });

  test('a stated share draws that share, with its window, observation and reset', () => {
    const { container } = show(
      record({
        billing: 'plan',
        quotas: [
          {
            label: 'Weekly allowance',
            window: '7 days',
            observedAt: Date.UTC(2026, 0, 12, 9, 0),
            resetsAt: Date.UTC(2026, 0, 19, 9, 0),
            remainingShare: { quality: 'provider-reported', percent: '38.50' },
          },
        ],
      }),
      { timeZone: 'UTC' },
    );

    expect(captions(container)).toEqual(['38.50% left']);
    expect(meters(container)).toEqual([
      { label: 'Provider quota, Weekly allowance', text: '38.50% left', now: 38.5 },
    ]);
    // The words between the date and the time differ between ICU builds, so only the date is held.
    expect(rows(container, 'quotas').map((row) => row.replace(/(2026).*UTC$/, '$1'))).toEqual([
      'Window: 7 days',
      'As of: Jan 12, 2026',
      'Resets: Jan 19, 2026',
    ]);
    expect(container.querySelectorAll('time')[1]?.getAttribute('datetime')).toBe(
      '2026-01-19T09:00:00.000Z',
    );
  });

  test('times are in the viewer’s zone unless the host names one, and say which', () => {
    // The viewer's zone is the process's own here.
    process.env['TZ'] = 'America/Denver';
    try {
      const entry = { remainingShare: { quality: 'unknown' }, resetsAt: Date.UTC(2026, 0, 19, 9) };
      const viewer = show(one(entry));
      expect(viewer.container.querySelector('time')?.textContent).toMatch(/2:00.AM.MST$/);
      cleanup();

      const named = show(one(entry), { timeZone: 'Asia/Tokyo' });
      expect(named.container.querySelector('time')?.textContent).toMatch(/6:00.PM.GMT\+9$/);
      cleanup();

      const wrong = show(one(entry), { timeZone: 'Nowhere/Special' });
      expect(wrong.container.querySelector('time')?.textContent).toMatch(/MST$/);
    } finally {
      // The test lanes run in UTC.
      process.env['TZ'] = 'UTC';
    }
  });

  test('a reached limit comes first, toned by whether it is said to be enforced', () => {
    const share = { remainingShare: { quality: 'provider-reported', percent: '0' } };
    const { container } = show(
      record({
        quotas: [
          { label: 'Enforced', enforcement: 'enforced', ...share },
          { label: 'Observed', enforcement: 'observed', ...share },
          { label: 'Unsaid', used: tokens('500'), limit: tokens('500') },
        ],
      }),
    );

    expect(reached(container)).toEqual(['Limit reached', 'Limit reached', 'Limit reached']);
    expect(
      [...container.querySelectorAll('[data-usage-reached] [data-cinder-status]')].map((dot) =>
        dot.getAttribute('data-cinder-status'),
      ),
    ).toEqual(['danger', 'warning', 'warning']);
    for (const entry of container.querySelectorAll('[data-usage-entry]')) {
      expect(entry.children[1]?.hasAttribute('data-usage-reached')).toBe(true);
    }
    expect(captions(container)).toEqual(['0% left', '0% left', '500 of 500 tokens used']);
    expect(meters(container).map((meter) => meter.now)).toEqual([0, 0, 100]);
  });

  test.each([
    // used, remaining, limit, line above the bar, bar, reached, rows
    ['used alone', ['400'], [], ['500'], '400 of 500 tokens used', 80, false, []],
    ['remaining alone', [], ['100'], ['500'], '100 of 500 tokens left', 20, false, []],
    [
      'both, agreeing',
      ['400'],
      ['100'],
      ['500'],
      '100 of 500 tokens left',
      20,
      false,
      ['Used: 400 tokens'],
    ],
    [
      'all used up with some left',
      ['500'],
      ['100', 'estimated'],
      ['500'],
      undefined,
      undefined,
      false,
      ['Used: 500 tokens', 'Remaining: 100 tokens (estimated)', 'Limit: 500 tokens'],
    ],
    [
      'an estimated use that does not add up',
      ['401', 'estimated'],
      ['100'],
      ['500'],
      '100 of 500 tokens left',
      20,
      false,
      ['Used: 401 tokens (estimated)'],
    ],
    [
      'an estimated remainder that does not add up',
      ['2'],
      ['0', 'estimated'],
      ['10'],
      '2 of 10 tokens used',
      20,
      false,
      ['Remaining: 0 tokens (estimated)'],
    ],
    [
      'two reported figures against an estimated limit',
      ['401'],
      ['100'],
      ['500', 'estimated'],
      undefined,
      undefined,
      false,
      ['Used: 401 tokens', 'Remaining: 100 tokens', 'Limit: 500 tokens (estimated)'],
    ],
    [
      'two estimates that disagree',
      ['401', 'estimated'],
      ['100', 'estimated'],
      ['500'],
      undefined,
      undefined,
      false,
      ['Used: 401 tokens (estimated)', 'Remaining: 100 tokens (estimated)', 'Limit: 500 tokens'],
    ],
    [
      'nothing left but not all used',
      ['2'],
      ['0'],
      ['10'],
      undefined,
      undefined,
      true,
      ['Used: 2 tokens', 'Remaining: 0 tokens', 'Limit: 10 tokens'],
    ],
    [
      'an overrun',
      ['600'],
      ['0'],
      ['500'],
      '600 of 500 tokens used',
      100,
      true,
      ['Remaining: 0 tokens'],
    ],
    [
      'remaining equal to the limit',
      [],
      ['500'],
      ['500'],
      '500 of 500 tokens left',
      100,
      false,
      [],
    ],
    [
      'a zero limit with use',
      ['5'],
      [],
      ['0'],
      undefined,
      undefined,
      true,
      ['Used: 5 tokens', 'Limit: 0 tokens'],
    ],
    [
      'nothing left, no limit',
      [],
      ['0'],
      [],
      undefined,
      undefined,
      true,
      ['Remaining: 0 tokens', 'Limit: Unknown'],
    ],
  ] as const)('%s', (_name, used, remaining, limit, caption, percent, isReached, expected) => {
    const quantity = ([value, quality]: readonly string[]) =>
      value === undefined ? undefined : tokens(value, quality);
    const { container } = show(
      one({ used: quantity(used), remaining: quantity(remaining), limit: quantity(limit) }),
    );

    expect(captions(container)).toEqual(caption === undefined ? [] : [caption]);
    expect<unknown>(meters(container).map((meter) => [meter.text, meter.now])).toEqual(
      percent === undefined ? [] : [[caption, percent]],
    );
    expect(reached(container)).toEqual(isReached ? ['Limit reached'] : []);
    expect(rows(container, 'quotas')).toEqual([...expected]);
  });

  test('five dollars against a limit of none is reached', () => {
    const { container } = show(one({ used: dollars('5'), limit: dollars('0') }));

    expect(reached(container)).toEqual(['Limit reached']);
    expect(meters(container)).toEqual([]);
  });

  test('a conclusion that rests on an estimate is worded as one', () => {
    for (const entry of [
      { remaining: tokens('0', 'estimated') },
      { used: tokens('5', 'estimated'), limit: tokens('5') },
      { used: tokens('5'), limit: tokens('5', 'estimated') },
      { used: tokens('5', 'estimated'), limit: tokens('5'), remaining: tokens('0', 'estimated') },
      { used: tokens('5'), limit: tokens('5', 'estimated'), remaining: tokens('0', 'estimated') },
      { remainingShare: { quality: 'estimated', percent: '0' } },
    ]) {
      const { container } = show(one(entry));
      expect(reached(container)).toEqual(['Limit reached (estimated)']);
      cleanup();
    }
  });

  test('a reported use that reaches the limit needs no estimate to prove it', () => {
    const { container } = show(
      one({ used: tokens('500'), remaining: tokens('0', 'estimated'), limit: tokens('500') }),
    );

    expect(reached(container)).toEqual(['Limit reached']);
  });

  test('a line above a bar keeps each estimate’s mark', () => {
    const { container } = show(
      record({
        quotas: [
          { label: 'A', used: tokens('1', 'estimated'), limit: tokens('10') },
          { label: 'B', remaining: tokens('1'), limit: tokens('1', 'estimated') },
          { label: 'C', remainingShare: { quality: 'estimated', percent: '38' } },
        ],
      }),
    );

    expect(captions(container)).toEqual([
      '1 (estimated) of 10 tokens used',
      '1 of 1 token (estimated) left',
      '38% (estimated) left',
    ]);
  });

  test('a real charge stands alone', () => {
    const { container } = show(record({ charge: charged(paid('1.25')) }));

    expect(rows(container, 'cost')).toEqual(['Charge: $1.25']);
  });

  test('a charge and a retail estimate are two labelled rows and never one figure', () => {
    const { container } = show(
      record({
        charge: charged(paid('1.25')),
        modeledRetailValues: [paid('4.75', 'USD', 'estimated')],
      }),
    );

    expect(rows(container, 'cost')).toEqual([
      'Charge: $1.25',
      'Retail estimate, not a charge: $4.75 (estimated)',
    ]);
    expect(container.textContent).not.toContain('6.00');
  });

  test('a contradiction reads the safer way and does not throw', () => {
    for (const [usage, cost] of [
      [
        record({ modeledRetailValues: [paid('4.75')] }),
        ['Retail estimate, not a charge: $4.75 (estimated)'],
      ],
      [record({ charge: charged(paid('1', 'USD', 'estimated')) }), ['Charge: Unknown']],
      [record({ charge: { kind: 'covered-by-plan' } }), ['Charge: Unknown']],
      [record({ billing: 'none', charge: charged(paid('5')) }), ['Charge: Unknown']],
      [record({ billing: 'none', charge: { kind: 'unpriced' } }), ['Charge: Unknown']],
      [record({ charge: { kind: 'free', amounts: [paid('1')] } }), ['Charge: Unknown']],
      [record({ charge: charged() }), ['Charge: Unknown']],
    ] as const) {
      const { container } = show(usage);
      expect(rows(container, 'cost')).toEqual([...cost]);
      cleanup();
    }
    for (const status of ['loading', 'empty']) {
      const { container } = show(record({ tokens: counts }), { status });
      expect(rows(container)).toEqual([]);
      cleanup();
    }
  });

  test('with no reported figure, the note about reported figures is left out', () => {
    const estimate = count('1', 'estimated');
    const { container } = show(
      record({
        tokens: { input: estimate, output: estimate },
        modeledRetailValues: [paid('4', 'USD', 'estimated')],
        quotas: [
          { label: 'A', used: tokens('1', 'estimated'), limit: tokens('10', 'estimated') },
          { label: 'B', remainingShare: { quality: 'estimated', percent: '5' } },
          {
            label: 'C',
            used: { ...dollars('1'), quality: 'estimated' },
            limit: { ...dollars('2'), quality: 'estimated' },
          },
        ],
      }),
    );

    expect(container.textContent).not.toContain(note);
    expect(container.querySelector('[role="meter"]')?.hasAttribute('aria-describedby')).toBe(false);
  });

  test('a nothing-left figure in another unit says nothing about the limit', () => {
    const { container } = show(
      one({ used: tokens('2'), remaining: of('0', 'requests'), limit: tokens('10') }),
    );

    expect(reached(container)).toEqual([]);
    expect(meters(container)).toEqual([]);
    expect(rows(container, 'quotas')).toEqual([
      'Used: 2 tokens',
      'Remaining: 0 requests',
      'Limit: 10 tokens',
    ]);
  });

  test('an overrun fills the bar without a warning and keeps the real figures', () => {
    const warn = spyOn(console, 'warn');
    try {
      const { container } = show(one({ used: tokens('600'), limit: tokens('500') }));

      expect(meters(container)).toEqual([
        { label: 'Provider quota, Quota', text: '600 of 500 tokens used', now: 100 },
      ]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('no mix of figures lets the words and the bar disagree', () => {
    const options: (UsageQuantity | undefined)[] = [undefined, { quality: 'unknown' }];
    for (const unit of ['tokens', 'requests']) {
      for (const value of ['0', '2', '10', '600']) {
        for (const quality of ['provider-reported', 'estimated']) {
          options.push(of(value, unit, quality));
        }
      }
    }
    const wrong: unknown[] = [];
    let combinations = 0;
    for (const used of options) {
      for (const remaining of options) {
        for (const limit of options) {
          combinations += 1;
          const entry = usageView(
            record({ quotas: [{ label: 'Q', used, remaining, limit } as never] }),
            defaultUsageBreakdownCopy,
            'UTC',
          ).quotas[0]!;
          const readable = (quantity: UsageQuantity | undefined) =>
            quantity !== undefined && quantity.quality !== 'unknown' ? quantity : undefined;
          const rest = readable(remaining);
          const cap = readable(limit);
          const inUnit = cap !== undefined && rest?.unit === cap.unit;
          const { bar } = entry;
          const said = entry.reached !== undefined;
          const exhausted =
            bar !== undefined &&
            (bar.caption.endsWith(' left') ? bar.percent === 0 : bar.percent === 100);
          const faults = [
            bar !== undefined && (bar.percent < 0 || bar.percent > 100) && 'bar out of range',
            bar !== undefined && said !== exhausted && 'words and bar disagree',
            said && inUnit && rest.value !== '0' && 'reached beside a remainder',
            rest?.value === '0' && cap !== undefined && !inUnit && bar && 'bar beside a zero',
            said &&
              !(rest?.value === '0' && (cap === undefined || inUnit)) &&
              !(cap && readable(used)?.unit === cap.unit) &&
              'reached on another unit',
          ].filter(Boolean);
          if (faults.length > 0) wrong.push({ used, remaining, limit, faults });
        }
      }
    }

    expect(combinations).toBe(5832);
    expect(wrong.slice(0, 5)).toEqual([]);
  });

  test('two currencies are two amounts with no sum and no shared bar', () => {
    const { container } = show(
      record({
        charge: charged(paid('10'), paid('20', 'EUR')),
        budgets: [{ label: 'Team budget', used: dollars('10'), limit: dollars('20', 'EUR') }],
      }),
    );

    expect(rows(container, 'cost')).toEqual(['Charge: $10.00', 'Charge: €20.00']);
    expect(container.textContent).not.toContain('30');
    expect(meters(container)).toEqual([]);
  });

  test('a budget stays apart from the quota and the charge, and its enforcement is a claim', () => {
    const { container } = show(
      record({
        billing: 'platform',
        charge: charged(paid('2')),
        quotas: [
          { label: 'Requests per minute', used: of('1', 'requests'), limit: of('10', 'requests') },
        ],
        budgets: [
          {
            label: 'Monthly budget',
            enforcement: 'enforced',
            used: dollars('25'),
            limit: dollars('100'),
          },
          { label: 'Team guide', enforcement: 'observed', used: dollars('25') },
          { label: 'Other' },
        ],
      }),
    );

    expect(captions(container)).toEqual(['1 of 10 requests used', '$25.00 of $100.00 used']);
    expect(rows(container, 'budgets')).toEqual([
      'Reported enforcement: Enforced',
      'Used: $25.00',
      'Limit: Unknown',
      'Reported enforcement: Observed only, not enforced',
      'Remaining: Unknown',
      'Reported enforcement: Unknown',
    ]);
    expect(rows(container, 'cost')).toEqual(['Charge: $2.00']);
    expect(meters(container).map((meter) => [meter.label, meter.now])).toEqual([
      ['Provider quota, Requests per minute', 10],
      ['Budget, Monthly budget', 25],
    ]);
  });

  test('a local model has counts and no money row', () => {
    const { container } = show(record({ billing: 'none', runtime: 'local', tokens: counts }));

    expect(rows(container, 'details')).toEqual([
      'Billing source: Local model, nothing billed',
      'Reported location: Local Worker',
    ]);
    expect(rows(container, 'tokens')).toHaveLength(4);
    expect(container.querySelector('[data-usage-section="cost"]')).toBeNull();
    expect(container.textContent).not.toContain('$');
  });

  test('an unpriced call says the price is unknown and never zero', () => {
    const { container } = show(record({ charge: { kind: 'unpriced' } }));

    expect(rows(container, 'cost')).toEqual(['Charge: Price unknown']);
    expect(container.textContent).not.toContain('0.00');
  });

  test('a reported zero and an unknown value read differently', () => {
    const { container } = show(
      record({
        runtime: 'unknown',
        billing: 'unknown',
        tokens: { input: count('0'), output: { quality: 'unknown' } },
        charge: charged({ quality: 'unknown' }),
      }),
    );

    expect(rows(container)).toEqual([
      'Billing source: Unknown',
      'Reported location: Unknown',
      'Input: 0',
      'Output: Unknown',
      'Charge: Unknown',
    ]);
  });

  test('the note about estimates is said once, only beside figures, and describes each meter', () => {
    const { container } = show(one({ used: tokens('1'), limit: tokens('10') }));
    const described = container.querySelector('[role="meter"]')!.getAttribute('aria-describedby')!;

    expect(squash(container.querySelector(`[id="${described}"]`)?.textContent)).toBe(note);
    expect(container.textContent.split(note)).toHaveLength(2);
    cleanup();

    for (const usage of [
      record({ tokens: counts }),
      record({ charge: charged(paid('1')) }),
      one({ used: dollars('1') }),
      one({ remainingShare: { quality: 'provider-reported', percent: '38' } }),
    ]) {
      expect(show(usage).container.textContent).toContain(note);
      cleanup();
    }

    const unknown = show(
      record({
        tokens: { input: { quality: 'unknown' }, output: { quality: 'unknown' } },
        quotas: [{ label: 'Q', used: { quality: 'unknown' } }],
      }),
    );
    expect(unknown.container.textContent).not.toContain(note);
  });

  test('partial usage says what is covered and that the rest is missing', async () => {
    const { container, rerender } = show(record({ partial: { covered: '3 of 5 model calls' } }));
    const partial = () => squash(container.querySelector('[data-usage-partial]')?.textContent);

    expect(partial()).toBe('Partial usage. Covers 3 of 5 model calls. The rest is missing.');
    await rerender({ label: 'Usage', usage: record({ partial: { covered: ' ' } }) });
    expect(partial()).toBe('Partial usage. The rest is missing.');
  });

  test.each([
    ['loading', 'Loading usage', undefined],
    ['delayed', 'Usage has not arrived yet', 'warning'],
    ['empty', 'No usage recorded', undefined],
    ['failed', 'Usage could not be loaded', 'danger'],
    ['on-strike', 'Usage status unknown', undefined],
  ])('the %s status has its own words', (status, words, tone) => {
    const { container } = show(undefined, { status });
    const line = container.querySelector('[data-usage-status]')!;

    expect(squash(line.textContent)).toBe(words);
    expect(
      line.querySelector('[data-cinder-status]')?.getAttribute('data-cinder-status') ?? undefined,
    ).toBe(tone);
    expect(container.querySelectorAll('dt')).toHaveLength(0);
    expect(container.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  test('a delayed or failed load keeps the figures it has', () => {
    for (const status of ['delayed', 'failed']) {
      const { container } = show(record({ tokens: counts }), { status });
      expect(rows(container, 'tokens')).toHaveLength(4);
      expect(container.querySelector('[data-usage-status]')).not.toBeNull();
      cleanup();
    }
    const { container } = show(undefined);
    expect(container.textContent).toContain('No usage recorded');
  });

  test.each([
    ['failed', 'Usage could not be updated. These figures are from earlier.'],
    ['delayed', 'Newer usage has not arrived yet. These figures are from earlier.'],
  ])('a %s load says the figures it kept are from earlier', (status, words) => {
    const { container } = show(record({ tokens: counts }), { status });

    expect(squash(container.querySelector('[data-usage-status]')?.textContent)).toBe(words);
  });

  test.each(['failed', 'delayed'])('a consumer’s own %s words still win', (status) => {
    for (const usage of [undefined, record({ tokens: counts })]) {
      const { container } = show(usage, {
        status,
        copy: { statusLabel: (kind: string) => `Our ${kind}` },
      });

      expect(squash(container.querySelector('[data-usage-status]')?.textContent)).toBe(
        `Our ${status}`,
      );
      cleanup();
    }
  });

  test('a corrected value replaces the earlier one and is not announced', async () => {
    const { container, rerender } = show(record({ tokens: counts }));

    await rerender({
      label: 'Usage',
      usage: record({ corrected: true, tokens: { ...counts, input: count('1250') } }),
    });

    expect(rows(container, 'tokens')[0]).toBe('Input: 1,250');
    expect(container.textContent).not.toContain('1,200');
    expect(container.textContent).toContain('Corrected since first reported');
    expect(container.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  test.each([false, 'yes', 1, null])('corrected: %p is not a correction', (corrected) => {
    const { container } = show(record({ corrected }));

    expect(container.textContent).not.toContain('Corrected since first reported');
  });

  test('a count above 2^53 and a long fraction keep every digit', () => {
    const { container } = show(
      record({
        tokens: {
          input: count('9007199254740993'),
          output: count(12345678901234567890123n),
        },
        charge: charged(
          paid('0.000000000001'),
          paid('123456789012345.123456789012'),
          paid('5.5', 'JPY'),
          paid('1.500'),
        ),
        quotas: [{ label: 'Credits', used: of('1.0', 'credits'), limit: of('38.50', 'credits') }],
      }),
    );

    expect(rows(container, 'tokens')).toEqual([
      'Input: 9,007,199,254,740,993',
      'Output: 12,345,678,901,234,567,890,123',
    ]);
    expect(rows(container, 'cost')).toEqual([
      'Charge: $0.000000000001',
      'Charge: $123,456,789,012,345.123456789012',
      'Charge: ¥5.5',
      'Charge: $1.500',
    ]);
    expect(captions(container)).toEqual(['1.0 of 38.50 credits used']);
  });

  test.each([
    '',
    ' 12',
    '12 ',
    '0x10',
    '1e3',
    'Infinity',
    '-0',
    '-1',
    '007',
    '1,200',
    '1.',
    '.5',
    12,
    -1n,
    null,
    undefined,
    {},
  ])('a bad count %p reads as unknown and does not throw', (value) => {
    const { container } = show(
      record({
        tokens: { input: count(value), output: null },
        charge: charged(paid(value)),
        quotas: [{ label: 'Quota', used: tokens(value as string), limit: tokens('10') }],
      }),
    );

    expect(rows(container, 'tokens')).toEqual(['Input: Unknown', 'Output: Unknown']);
    expect(rows(container, 'cost')).toEqual(['Charge: Unknown']);
    expect(rows(container, 'quotas')[0]).toBe('Used: Unknown');
    expect(meters(container)).toEqual([]);
  });

  test.each([undefined, 'measured', 'guessed'])('the quality %p is unknown', (quality) => {
    const { container } = show(
      record({
        tokens: { input: { quality, value: '1' }, output: count('1') },
        quotas: [
          { label: 'Q', used: { quality, value: '1', unit: 'tokens' }, limit: tokens('2') },
          { label: 'S', remainingShare: { quality, percent: '1' } },
        ],
      }),
    );

    expect(rows(container, 'tokens')[0]).toBe('Input: Unknown');
    expect(rows(container, 'quotas')).toEqual([
      'Used: Unknown',
      'Limit: 2 tokens',
      'Remaining: Unknown',
    ]);
    expect(meters(container)).toEqual([]);
  });

  test.each([38, 38n, '100.5', 'most', '-1', undefined])('the share %p is unknown', (percent) => {
    const { container } = show(one({ remainingShare: { quality: 'provider-reported', percent } }));

    expect(rows(container, 'quotas')).toEqual(['Remaining: Unknown']);
    expect(meters(container)).toEqual([]);
  });

  test('a number of more than 100 digits is unknown, in the bar as well', () => {
    const longest = '9'.repeat(100);
    const over = `1${'0'.repeat(100)}`;
    const { container } = show(
      record({
        tokens: { input: count(longest), output: count(over) },
        charge: charged(paid(over), paid(`1.${'1'.repeat(101)}`)),
        quotas: [
          { label: 'A', used: tokens(over), limit: tokens(longest) },
          {
            label: 'B',
            used: { quality: 'provider-reported', value: BigInt(over), unit: 'tokens' },
          },
        ],
      }),
    );

    expect(rows(container, 'tokens')[0]!.replaceAll(',', '')).toBe(`Input: ${longest}`);
    expect(rows(container, 'tokens')[1]).toBe('Output: Unknown');
    expect(rows(container, 'cost')).toEqual(['Charge: Unknown', 'Charge: Unknown']);
    expect(rows(container, 'quotas')[0]).toBe('Used: Unknown');
    expect(meters(container)).toEqual([]);
    expect(container.textContent).not.toContain('∞');
  });

  test('a fraction of 100 digits keeps every one', () => {
    const fraction = '1'.repeat(100);
    const { container } = show(record({ charge: charged(paid(`1.${fraction}`)) }));

    expect(rows(container, 'cost')).toEqual([`Charge: $1.${fraction}`]);
  });

  test('with nothing to note, no empty block stands above the figures', () => {
    const { container } = show(record({ charge: { kind: 'unpriced' } }));

    expect(container.querySelector('.usage-breakdown__notes')).toBeNull();
    cleanup();

    const corrected = show(record({ charge: { kind: 'unpriced' }, corrected: true }));
    expect(corrected.container.querySelector('.usage-breakdown__notes')).not.toBeNull();
  });

  test('a bad currency, time or list reads as unknown or is left out', () => {
    const { container } = show(
      record({
        charge: charged(paid('1', 'US'), paid('1', '1AB')),
        quotas: [{ label: 'Never', resetsAt: Number.NaN, observedAt: 'soon' }, null],
        budgets: 'none',
        modeledRetailValues: {},
      }),
    );

    expect(rows(container, 'cost')).toEqual(['Charge: Unknown', 'Charge: Unknown']);
    expect(rows(container, 'quotas')).toEqual(['Remaining: Unknown']);
  });

  test('a null where a value may be left out reads as left out', () => {
    const { container } = show(
      record({
        billing: 'none',
        model: null,
        tokens: null,
        charge: null,
        modeledRetailValues: null,
        partial: null,
        quotas: [{ label: null, remainingShare: null, enforcement: null }],
      }),
    );

    expect(container.querySelector('[data-usage-partial]')).toBeNull();
    expect(container.querySelector('[data-usage-section="cost"]')).toBeNull();
    expect(rows(container, 'quotas')).toEqual([
      'Remaining: Unknown',
      'Reported enforcement: Unknown',
    ]);
    cleanup();

    const empty = show(null);
    expect(empty.container.textContent).toContain('No usage recorded');
  });

  test('a unit the component does not know is unknown', () => {
    const { container } = show(one({ used: of('5', 'minutes'), limit: of('10', 'minutes') }));

    expect(rows(container, 'quotas')).toEqual(['Used: Unknown', 'Limit: Unknown']);
    expect(meters(container)).toEqual([]);
  });

  test('a fraction is not a number of tokens or requests, but is a number of credits', () => {
    const { container } = show(
      record({
        quotas: [
          { label: 'Tokens', used: tokens('1.5'), limit: tokens('10') },
          { label: 'Credits', used: of('2.5', 'credits'), limit: of('10', 'credits') },
        ],
      }),
    );

    expect(rows(container, 'quotas')[0]).toBe('Used: Unknown');
    expect(meters(container).map((meter) => [meter.label, meter.now])).toEqual([
      ['Provider quota, Credits', 25],
    ]);
  });

  test('a bar for huge amounts is neither empty nor full until the figures are', () => {
    const limit = `1${'0'.repeat(40)}`;
    const { container } = show(
      record({
        quotas: [
          { label: 'Barely', used: tokens('1'), limit: tokens(limit) },
          { label: 'Nearly', used: tokens('9'.repeat(40)), limit: tokens(limit) },
          { label: 'Over', used: tokens(`2${limit}`), limit: tokens(limit) },
        ],
      }),
    );

    expect(meters(container).map((meter) => meter.now)).toEqual([0.01, 99.99, 100]);
  });

  test('long and right-to-left names stay text, without directional controls', () => {
    const mark = String.fromCodePoint(0x202e);
    const name = `<b>Model</b> ${mark}שלום${'long'.repeat(40)}`;
    const { container } = show(
      record({ model: name, quotas: [{ label: name, used: tokens('1'), limit: tokens('2') }] }),
      { label: name },
    );

    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('section')?.getAttribute('aria-label')).not.toContain(mark);
    expect(rows(container, 'details')[0]).toContain('<b>Model</b> שלום');
    expect(rows(container, 'details')[0]).not.toContain(mark);
    expect(meters(container)[0]!.label).toStartWith('Provider quota, <b>Model</b> שלום');
    expect(meters(container)[0]!.label).not.toContain(mark);
    expect(container.querySelector('[data-usage-entry] bdi')?.textContent).toBe(name);
  });

  test('an entry’s heading carries its label one level down, and a blank one is left out', () => {
    const { container } = show(
      record({
        charge: { kind: 'unpriced' },
        quotas: [
          { label: 'Weekly', used: tokens('1') },
          { label: '  ', used: tokens('1') },
        ],
      }),
      { headingLevel: 4, copy: { costHeading: 'Spend', unpriced: 'Not priced' } },
    );

    expect(container.querySelector('[data-usage-section="cost"] h4')?.textContent).toBe('Spend');
    expect(rows(container, 'cost')).toEqual(['Charge: Not priced']);
    expect(texts(container, '[data-usage-section="quotas"] h4')).toEqual(['Provider quota']);
    expect(texts(container, '[data-usage-entry] h5')).toEqual(['Weekly']);
    expect(container.querySelectorAll('h3')).toHaveLength(0);
  });

  test('every random run of digits up to the limit comes through the display', () => {
    for (let round = 0; round < 60; round += 1) {
      const length = round === 0 ? 100 : 1 + Math.floor(Math.random() * 100);
      const digits = Array.from({ length }, (_, index) =>
        String(index === 0 ? 1 + Math.floor(Math.random() * 9) : Math.floor(Math.random() * 10)),
      ).join('');
      const { container } = show(
        record({ tokens: { input: count(digits), output: count(BigInt(digits)) } }),
      );

      const shown = rows(container, 'tokens').map((row) => row.replace(/^[^:]+: |,/g, ''));
      expect(shown).toEqual([digits, digits]);
      cleanup();
    }
  });

  test('no pair of unlike units or currencies ever gives a bar', () => {
    const quantities: UsageQuantity[] = [
      tokens('5'),
      of('5', 'requests'),
      of('5', 'credits'),
      dollars('5'),
      dollars('5', 'EUR'),
      dollars('5', 'JPY'),
    ];
    const key = (quantity: UsageQuantity) => `${quantity.unit}:${quantity.currency ?? ''}`;

    for (const amount of quantities) {
      for (const limit of quantities) {
        for (const side of ['used', 'remaining'] as const) {
          const { container } = show(one({ [side]: amount, limit }));
          expect({ amount, limit, bars: meters(container).length }).toEqual({
            amount,
            limit,
            bars: key(amount) === key(limit) ? 1 : 0,
          });
          cleanup();
        }
      }
    }
  });
});
