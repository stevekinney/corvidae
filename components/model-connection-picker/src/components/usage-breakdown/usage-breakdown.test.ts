/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import type { UsageBreakdownProps, UsageQuantity, UsageRecord } from './usage-breakdown.types.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: UsageBreakdown } = await import('./usage-breakdown.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** A record with nothing but where it came from; each test adds what it is about. */
function record(overrides: Record<string, unknown> = {}): UsageRecord {
  return { billing: 'api-key', ranOn: 'hosted', ...overrides };
}

function show(usage: UsageRecord | undefined, props: Partial<UsageBreakdownProps> = {}) {
  return render(UsageBreakdown, { label: 'Usage', usage, ...props });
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

function meters(container: Element) {
  return [...container.querySelectorAll('[role="meter"]')].map((meter) => ({
    label: meter.getAttribute('aria-label'),
    text: meter.getAttribute('aria-valuetext'),
    now: Number(meter.getAttribute('aria-valuenow')),
  }));
}

const tokens = (value: string, quality = 'measured'): UsageQuantity =>
  ({ quality, value, unit: 'tokens' }) as UsageQuantity;
const dollars = (value: string, currency = 'USD'): UsageQuantity => ({
  quality: 'measured',
  value,
  unit: 'currency',
  currency,
});
const counts = {
  input: { quality: 'measured', value: '1200' },
  output: { quality: 'measured', value: '340' },
  cachedInput: { quality: 'measured', value: '1000' },
  reasoning: { quality: 'estimated', value: '90' },
} as const;

describe('usage breakdown', () => {
  test('a subscription call with an unknown allowance has no bar and no percentage', () => {
    const { container } = show(
      record({ billing: 'plan', tokens: counts, charge: { kind: 'covered-by-plan' } }),
    );

    expect(rows(container, 'tokens')).toEqual([
      'Input: 1,200 (measured)',
      'Of which cached input: 1,000 (measured)',
      'Output: 340 (measured)',
      'Of which reasoning: 90 (estimated)',
    ]);
    expect(rows(container, 'cost')).toEqual(['Charge: Covered by your plan']);
    expect(rows(container, 'quota')).toEqual(['Remaining: Unknown']);
    expect(meters(container)).toEqual([]);
    expect(container.textContent).not.toContain('%');
  });

  test('a stated share draws that share, with its window and reset and no amount', () => {
    const { container } = show(
      record({
        billing: 'plan',
        quota: [
          {
            id: 'week',
            label: 'Weekly allowance',
            window: '7 days',
            resetsAt: Date.UTC(2026, 0, 19, 9, 0),
            remainingShare: { quality: 'measured', percent: '38' },
          },
        ],
      }),
    );

    // The words between the date and the time differ between ICU builds, so only the date is held.
    expect(rows(container, 'quota').map((row) => row.replace(/(2026).*UTC$/, '$1'))).toEqual([
      'Remaining: 38% (measured)',
      'Window: 7 days',
      'Resets: Jan 19, 2026',
    ]);
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-01-19T09:00:00.000Z',
    );
    expect(meters(container)).toEqual([
      { label: 'Provider quota, Weekly allowance', text: 'Remaining: 38% (measured)', now: 38 },
    ]);
  });

  test('an exhausted allowance says so in words that agree with the bar', () => {
    const { container } = show(
      record({
        billing: 'plan',
        quota: [
          {
            id: 'share',
            label: 'Weekly allowance',
            remainingShare: { quality: 'measured', percent: '0' },
          },
          { id: 'amounts', label: 'Requests', used: tokens('500'), limit: tokens('500') },
          { id: 'left', label: 'Left', remaining: tokens('0'), limit: tokens('500') },
        ],
      }),
    );

    expect(meters(container).map((meter) => [meter.text, meter.now])).toEqual([
      ['Remaining: 0% (measured). Status: Limit reached', 0],
      ['Used: 500 tokens (measured). Limit: 500 tokens (measured). Status: Limit reached', 100],
      ['Remaining: 0 tokens (measured). Limit: 500 tokens (measured). Status: Limit reached', 0],
    ]);
    expect(rows(container, 'quota').filter((row) => row === 'Status: Limit reached')).toHaveLength(
      3,
    );
  });

  test('nothing left empties the bar even where the figures used disagree', () => {
    const { container } = show(
      record({
        quota: [
          {
            id: 'q',
            label: 'Requests',
            used: tokens('2'),
            remaining: tokens('0'),
            limit: tokens('10'),
          },
        ],
      }),
    );

    expect(meters(container).map((meter) => meter.now)).toEqual([0]);
    expect(rows(container, 'quota')).toContain('Status: Limit reached');
  });

  test('a charge with no amount listed is unknown', () => {
    const { container } = show(record({ charge: { kind: 'charged', amounts: [] } }));

    expect(rows(container, 'cost')).toEqual(['Charge: Unknown']);
  });

  test('a real charge shows its currency and quality', () => {
    const { container } = show(
      record({
        charge: {
          kind: 'charged',
          amounts: [{ quality: 'measured', value: '1.25', currency: 'USD' }],
        },
      }),
    );

    expect(rows(container, 'cost')).toEqual(['Charge: $1.25 (measured)']);
  });

  test('a charge and a retail estimate are two labelled rows and never one figure', () => {
    const { container } = show(
      record({
        charge: {
          kind: 'charged',
          amounts: [{ quality: 'measured', value: '1.25', currency: 'USD' }],
        },
        retailEstimate: [{ quality: 'estimated', value: '4.75', currency: 'USD' }],
      }),
    );

    expect(rows(container, 'cost')).toEqual([
      'Charge: $1.25 (measured)',
      'Retail estimate, not a charge: $4.75 (estimated)',
    ]);
    expect(container.textContent).not.toContain('6.00');
  });

  test('a retail estimate is never a charge, whatever a careless host calls it', () => {
    const { container } = show(
      record({ retailEstimate: [{ quality: 'measured', value: '4.75', currency: 'USD' }] }),
    );

    expect(rows(container, 'cost')).toEqual(['Retail estimate, not a charge: $4.75 (estimated)']);
  });

  test('two currencies are two amounts with no sum and no shared bar', () => {
    const { container } = show(
      record({
        charge: {
          kind: 'charged',
          amounts: [
            { quality: 'measured', value: '10', currency: 'USD' },
            { quality: 'measured', value: '20', currency: 'EUR' },
          ],
        },
        budget: [
          { id: 'b', label: 'Team budget', used: dollars('10'), limit: dollars('20', 'EUR') },
        ],
      }),
    );

    expect(rows(container, 'cost')).toEqual([
      'Charge: $10.00 (measured)',
      'Charge: €20.00 (measured)',
    ]);
    expect(container.textContent).not.toContain('30');
    expect(meters(container)).toEqual([]);
  });

  test('a budget stays apart from the quota and the charge, enforced or observed', () => {
    const { container } = show(
      record({
        billing: 'platform',
        charge: {
          kind: 'charged',
          amounts: [{ quality: 'measured', value: '2', currency: 'USD' }],
        },
        quota: [{ id: 'q', label: 'Requests per minute', used: tokens('1'), limit: tokens('10') }],
        budget: [
          {
            id: 'hard',
            label: 'Monthly budget',
            enforcement: 'enforced',
            used: dollars('25'),
            limit: dollars('100'),
          },
          { id: 'soft', label: 'Team guide', enforcement: 'observed', used: dollars('25') },
          { id: 'unsaid', label: 'Other' },
        ],
      }),
    );

    expect(rows(container, 'budget')).toEqual([
      'Used: $25.00 (measured)',
      'Limit: $100.00 (measured)',
      'Enforcement: Enforced',
      'Used: $25.00 (measured)',
      'Limit: Unknown',
      'Enforcement: Observed only, not enforced',
      'Remaining: Unknown',
      'Enforcement: Enforcement unknown',
    ]);
    expect(rows(container, 'cost')).toEqual(['Charge: $2.00 (measured)']);
    expect(meters(container).map((meter) => [meter.label, meter.now])).toEqual([
      ['Provider quota, Requests per minute', 10],
      ['Budget, Monthly budget', 25],
    ]);
  });

  test('a local model has counts and no money row', () => {
    const { container } = show(record({ billing: 'none', ranOn: 'worker', tokens: counts }));

    expect(rows(container, 'details')).toEqual([
      'Billing source: Local model, nothing billed',
      'Reported location: Worker',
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

  test('a measured zero and an unknown value read differently', () => {
    const { container } = show(
      record({
        ranOn: 'unknown',
        billing: 'unknown',
        tokens: { input: { quality: 'measured', value: '0' }, output: { quality: 'unknown' } },
        charge: { kind: 'charged', amounts: [{ quality: 'unknown' }] },
      }),
    );

    expect(rows(container)).toEqual([
      'Billing source: Billing source unknown',
      'Reported location: Unknown',
      'Input: 0 (measured)',
      'Output: Unknown',
      'Charge: Unknown',
    ]);
  });

  test('partial usage says what is covered and that the rest is missing', () => {
    const { container, rerender } = show(record({ partial: { covered: '3 of 5 model calls' } }));

    expect(squash(container.querySelector('[data-usage-partial]')?.textContent)).toBe(
      'Partial usage. Covers 3 of 5 model calls. The rest is missing.',
    );

    void rerender({ label: 'Usage', usage: record({ partial: { covered: ' ' } }) });
    return Promise.resolve().then(() => {
      expect(squash(container.querySelector('[data-usage-partial]')?.textContent)).toBe(
        'Partial usage. The rest is missing.',
      );
    });
  });

  test('delayed, empty and failed have their own words in one place', () => {
    for (const [status, words] of [
      ['delayed', 'Usage has not arrived yet'],
      ['empty', 'No usage recorded'],
      ['failed', 'Usage could not be loaded'],
    ] as const) {
      const { container } = show(undefined, { status });
      expect(squash(container.querySelector('[data-usage-status]')?.textContent)).toBe(words);
      expect(container.querySelectorAll('dt')).toHaveLength(0);
      cleanup();
    }

    const { container } = show(undefined);
    expect(container.textContent).toContain('No usage recorded');
  });

  test('a corrected value replaces the earlier one and is not announced', async () => {
    const first = record({ tokens: counts });
    const { container, rerender } = show(first);

    await rerender({
      label: 'Usage',
      usage: record({
        corrected: true,
        tokens: { ...counts, input: { quality: 'measured', value: '1250' } },
      }),
    });

    expect(rows(container, 'tokens')[0]).toBe('Input: 1,250 (measured)');
    expect(container.textContent).not.toContain('1,200');
    expect(container.textContent).toContain('Corrected since first reported');
    expect(container.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  test('a count above 2^53 and a long fraction keep every digit', () => {
    const { container } = show(
      record({
        tokens: {
          input: { quality: 'measured', value: '9007199254740993' },
          output: { quality: 'measured', value: 12345678901234567890123n },
        },
        charge: {
          kind: 'charged',
          amounts: [
            { quality: 'measured', value: '0.000000000001', currency: 'USD' },
            { quality: 'measured', value: '123456789012345.123456789012', currency: 'USD' },
            { quality: 'measured', value: '5.5', currency: 'JPY' },
          ],
        },
      }),
    );

    expect(rows(container, 'tokens')).toEqual([
      'Input: 9,007,199,254,740,993 (measured)',
      'Output: 12,345,678,901,234,567,890,123 (measured)',
    ]);
    expect(rows(container, 'cost')).toEqual([
      'Charge: $0.000000000001 (measured)',
      'Charge: $123,456,789,012,345.123456789012 (measured)',
      'Charge: ¥5.5 (measured)',
    ]);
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
        tokens: { input: { quality: 'measured', value }, output: null },
        charge: { kind: 'charged', amounts: [{ quality: 'measured', value, currency: 'USD' }] },
        quota: [{ id: 'q', label: 'Quota', used: tokens(value as string), limit: tokens('10') }],
      }),
    );

    expect(rows(container, 'tokens')).toEqual(['Input: Unknown', 'Output: Unknown']);
    expect(rows(container, 'cost')).toEqual(['Charge: Unknown']);
    expect(rows(container, 'quota')[0]).toBe('Used: Unknown');
    expect(meters(container)).toEqual([]);
  });

  test('a bad currency, quality, share, time or list reads as unknown', () => {
    const { container } = show(
      record({
        charge: {
          kind: 'charged',
          amounts: [
            { quality: 'measured', value: '1', currency: 'US' },
            { quality: 'measured', value: '1', currency: '1AB' },
            { quality: 'guessed', value: '1', currency: 'USD' },
          ],
        },
        quota: [
          { id: 'a', label: 'Over', remainingShare: { quality: 'measured', percent: '100.5' } },
          {
            id: 'b',
            label: 'Never',
            resetsAt: Number.NaN,
            remainingShare: { quality: 'measured', percent: 'most' },
          },
          null,
        ],
        budget: 'none',
        retailEstimate: {},
      }),
    );

    expect(rows(container, 'cost')).toEqual([
      'Charge: Unknown',
      'Charge: Unknown',
      'Charge: Unknown',
    ]);
    expect(rows(container, 'quota')).toEqual(['Remaining: Unknown', 'Remaining: Unknown']);
    expect(meters(container)).toEqual([]);
  });

  test('a null where a value may be left out reads as left out', () => {
    const { container } = show(
      record({
        billing: 'none',
        model: null,
        tokens: null,
        charge: null,
        retailEstimate: null,
        partial: null,
        quota: [{ id: 'q', label: null, remainingShare: null, enforcement: null }],
      }),
    );

    expect(container.querySelector('[data-usage-partial]')).toBeNull();
    expect(container.querySelector('[data-usage-section="cost"]')).toBeNull();
    expect(rows(container, 'quota')).toEqual([
      'Remaining: Unknown',
      'Enforcement: Enforcement unknown',
    ]);
    cleanup();

    const empty = show(null as unknown as undefined);
    expect(empty.container.textContent).toContain('No usage recorded');
  });

  test('a fraction is not a number of tokens or requests, but is a number of credits', () => {
    const { container } = show(
      record({
        quota: [
          { id: 'a', label: 'Tokens', used: tokens('1.5'), limit: tokens('10') },
          {
            id: 'b',
            label: 'Credits',
            used: { quality: 'measured', value: '2.5', unit: 'credits' },
            limit: { quality: 'measured', value: '10', unit: 'credits' },
          },
        ],
      }),
    );

    expect(rows(container, 'quota')[0]).toBe('Used: Unknown');
    expect(meters(container).map((meter) => [meter.label, meter.now])).toEqual([
      ['Provider quota, Credits', 25],
    ]);
  });

  test('a bar for huge amounts is neither empty nor full until the figures are', () => {
    const limit = `1${'0'.repeat(40)}`;
    const { container } = show(
      record({
        quota: [
          { id: 'a', label: 'Barely', used: tokens('1'), limit: tokens(limit) },
          { id: 'b', label: 'Nearly', used: tokens('9'.repeat(40)), limit: tokens(limit) },
          { id: 'c', label: 'Over', used: tokens(`2${limit}`), limit: tokens(limit) },
          { id: 'd', label: 'Zero limit', used: tokens('0'), limit: tokens('0') },
        ],
      }),
    );

    expect(meters(container).map((meter) => meter.now)).toEqual([0.01, 99.99, 100]);
  });

  test('long and right-to-left names stay text, without directional controls', () => {
    const name = `<b>Model</b> ${String.fromCodePoint(0x202e)}שלום${'long'.repeat(40)}`;
    const { container } = show(
      record({ model: name, quota: [{ id: 'q', label: name, used: tokens('1') }] }),
      { label: name },
    );

    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('section')?.getAttribute('aria-label')).not.toContain(
      String.fromCodePoint(0x202e),
    );
    expect(rows(container, 'details')[0]).toContain('<b>Model</b> שלום');
    expect(rows(container, 'details')[0]).not.toContain(String.fromCodePoint(0x202e));
  });

  test('copy and the heading level can be replaced', () => {
    const { container } = show(record({ charge: { kind: 'unpriced' } }), {
      headingLevel: 4,
      copy: { costHeading: 'Spend', unpriced: 'Not priced' },
    });

    expect(container.querySelector('[data-usage-section="cost"] h4')?.textContent).toBe('Spend');
    expect(rows(container, 'cost')).toEqual(['Charge: Not priced']);
  });

  test('every random run of up to 40 digits comes through the display', () => {
    for (let round = 0; round < 60; round += 1) {
      const length = 1 + Math.floor(Math.random() * 40);
      const digits = Array.from({ length }, (_, index) =>
        String(index === 0 ? 1 + Math.floor(Math.random() * 9) : Math.floor(Math.random() * 10)),
      ).join('');
      const { container } = show(
        record({
          tokens: {
            input: { quality: 'measured', value: digits },
            output: { quality: 'measured', value: BigInt(digits) },
          },
        }),
      );

      const shown = rows(container, 'tokens').map((row) =>
        row.replace(/^[^:]+: | \(measured\)$|,/g, ''),
      );
      expect(shown).toEqual([digits, digits]);
      cleanup();
    }
  });

  test('no pair of unlike units or currencies ever gives a bar', () => {
    const quantities: UsageQuantity[] = [
      tokens('5'),
      { quality: 'measured', value: '5', unit: 'requests' },
      { quality: 'measured', value: '5', unit: 'credits' },
      dollars('5'),
      dollars('5', 'EUR'),
      dollars('5', 'JPY'),
    ];
    const key = (quantity: UsageQuantity) => `${quantity.unit}:${quantity.currency ?? ''}`;

    for (const amount of quantities) {
      for (const limit of quantities) {
        for (const side of ['used', 'remaining'] as const) {
          const { container } = show(
            record({ quota: [{ id: 'q', label: 'Quota', [side]: amount, limit }] }),
          );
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
