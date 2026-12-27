/**
 * The chat's one context meter (COR-2438, COR-2726): the bar and its breakdown are Chat's
 * (`ChatContextMeter`); the page gives it the Bureau's report (`bureau.contexts.window`) with each
 * part named in the page's words, and the words the meter prints. The page's own tests
 * (`chat-conversation-settings.test.ts`) pin the meter on the real route.
 */
import { ChatContextMeter, formatTokens } from '@lostgradient/chat';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import type { ContextWindow } from '~/src/lib/bureau-client.ts';
import { NO_KEY_CASES } from '~/src/lib/format/no-key-cases.test-support.ts';

import {
  contextMeterLabels,
  contextReportOf,
  contextTotalOf,
  type ChatRunUsage,
} from './context-report.ts';

afterEach(cleanup);

const COPY = CHAT_COPY.contextWindow;

const REPORT: ContextWindow = {
  maxTokens: 200_000,
  usedEstimated: 84_000,
  usedReported: 80_500,
  categories: [
    { name: 'system', tokens: 4_000 },
    { name: 'tools', tokens: 10_000 },
    { name: 'messages', tokens: 60_000 },
    { name: 'memory', tokens: 6_000 },
    { name: 'attachments', tokens: 4_000 },
  ],
};

function mount(report: ContextWindow | undefined, failed = false) {
  return render(ChatContextMeter, {
    props: {
      report: report === undefined ? undefined : contextReportOf(report),
      failed,
      labels: contextMeterLabels(undefined),
    },
  });
}

function trigger(container: HTMLElement): HTMLElement {
  const found = container.querySelector<HTMLElement>('button.cinder-chat-context-meter');
  if (found === null) throw new Error('The meter did not render.');
  return found;
}

describe('the context report', () => {
  test('is the Bureau’s estimate over its window, with each part named in the page’s words', () => {
    expect(contextReportOf(REPORT)).toEqual({
      usedTokens: 84_000,
      maxTokens: 200_000,
      reportedTokens: 80_500,
      // The instructions and the tools are one part of the bar; the messages are the conversation.
      categories: [
        { id: 'instructions-and-tools', label: 'Instructions and tools', tokens: 14_000 },
        { id: 'messages', label: 'Conversation', tokens: 60_000 },
        { id: 'memory', label: 'Memory', tokens: 6_000 },
        { id: 'attachments', label: 'Attachments', tokens: 4_000 },
      ],
      total: undefined,
    });
  });

  test('totals the chat’s runs: their tokens, and the cost of those that were priced', () => {
    expect(contextTotalOf([])).toBeUndefined();
    expect(contextTotalOf([{ usage: null }, {}])).toBeUndefined();
    expect(
      contextTotalOf([
        { usage: { totalTokens: 100_000, costUsd: 0.2 } },
        { usage: { totalTokens: 18_400, costUsd: 0.11 } },
        { usage: null },
      ]),
    ).toEqual({ tokens: 118_400, cost: '$0.31' });
    expect(contextTotalOf([{ usage: { totalTokens: 10, costUsd: 0.001 } }])?.cost).toBe('< $0.01');
  });

  test('says at least when a run was not priced, and nothing of cost when none was', () => {
    expect(
      contextTotalOf([
        { usage: { totalTokens: 100, costUsd: 0.4 } },
        { usage: { totalTokens: 50, costUsd: null } },
      ]),
    ).toEqual({ tokens: 150, cost: 'at least $0.40' });
    expect(contextTotalOf([{ usage: { totalTokens: 50, costUsd: null } }])).toEqual({
      tokens: 50,
      cost: null,
    });
  });

  const footer = (...usage: NonNullable<ChatRunUsage['usage']>[]): string => {
    const total = contextTotalOf(usage.map((entry) => ({ usage: entry })));
    if (total === undefined) throw new Error('No run recorded usage.');
    return contextMeterLabels(total).total(formatTokens(total.tokens), total.cost);
  };
  const run = { totalTokens: 118_400, costUsd: 0.31 } as const;

  test.each([
    [{ ...run, costBasis: 'reported' }, 'Used in total: 118,400 tokens, $0.31'],
    [{ ...run, costBasis: 'estimated' }, 'Used in total: 118,400 tokens, $0.31 (estimated)'],
    [{ ...run, costIncomplete: true }, 'Used in total: 118,400 tokens, at least $0.31'],
    [
      { ...run, costBasis: 'mixed', costIncomplete: true },
      'Used in total: 118,400 tokens, at least $0.31 (estimated)',
    ],
    [
      { totalTokens: 50, costUsd: 0.001, costIncomplete: true },
      'Used in total: 50 tokens, known costs total less than $0.01',
    ],
    [
      { totalTokens: 10_000, costUsd: null, costIncomplete: true, billing: ['none'] },
      'Used in total: 10,000 tokens, nothing billed',
    ],
    [
      { totalTokens: 50, costUsd: null, costIncomplete: true },
      'Used in total: 50 tokens, cost unknown because no price is known for this model',
    ],
    [{ ...run, tokensUnstated: true }, 'Used in total: at least 118,400 tokens, $0.31'],
    [
      { totalTokens: 0, costUsd: null, costIncomplete: true, tokensUnstated: true },
      'Used in total: tokens unknown, cost unknown because no price is known for this model',
    ],
  ] as const)('AC3 and AC15: says %j as `%s`', (usage, words) => {
    expect(footer(usage)).toBe(words);
  });

  test.each(NO_KEY_CASES)('says $record in the footer', ({ usage, inSentence }) => {
    const said = inSentence ?? 'cost unknown because no price is known for this model';

    expect(footer(usage)).toBe(`Used in total: 1,500 tokens, ${said}`);
  });

  test('AC16: marks a total that holds an estimate and a run whose cost is missing', () => {
    expect(footer({ ...run, costBasis: 'estimated' }, { totalTokens: 0, costUsd: null })).toBe(
      'Used in total: 118,400 tokens, at least $0.31 (estimated)',
    );
  });

  test('keeps a window the model does not have, and a count the provider has not given, as null', () => {
    expect(contextReportOf({ ...REPORT, maxTokens: null, usedReported: null })).toMatchObject({
      maxTokens: null,
      reportedTokens: null,
    });
  });
});

describe('the context meter in the page’s words', () => {
  test('reads the share of the window as a percentage, and names it in full on its button', () => {
    const { container } = mount(REPORT);

    expect(container.querySelector('.cinder-chat-context-meter__reading')?.textContent).toBe('42%');
    expect(trigger(container).getAttribute('aria-label')).toBe(
      COPY.trigger(42, '84,000', '200,000'),
    );
  });

  test('says the tokens behind the percentage on focus, never as its reading', async () => {
    const { container } = mount(REPORT);

    await fireEvent.focus(trigger(container));
    await waitFor(() => expect(document.body.textContent).toContain('84K of 200K tokens'));
    expect(
      container.querySelector('.cinder-chat-context-meter__reading')?.textContent,
    ).not.toContain('tokens');
  });

  test('reads the token count, with an empty bar, when the model’s window is not known', () => {
    const { container } = mount({ ...REPORT, maxTokens: null });

    expect(container.querySelector('.cinder-chat-context-meter__reading')?.textContent).toBe(
      '84K tokens',
    );
    expect(trigger(container).getAttribute('aria-label')).toBe(COPY.trigger(null, '84,000', null));
  });

  test('opens to one bar and a legend in the page’s words, free last, with the total footer', async () => {
    const { container, findByTestId } = mount(REPORT);

    await fireEvent.click(trigger(container));

    const panel = await findByTestId('context-window');
    expect(panel.textContent).toContain(COPY.summary('84,000', '200,000'));
    expect(
      [...panel.querySelectorAll('[data-category]')].map((row) =>
        row.getAttribute('data-category'),
      ),
    ).toEqual(['instructions-and-tools', 'messages', 'memory', 'attachments', 'free']);
    expect(
      panel.querySelector('.cinder-chat-context-window__bar')?.getAttribute('aria-label'),
    ).toBe(
      COPY.barDescription([
        COPY.category('Instructions and tools', '14,000', '7%'),
        COPY.category('Conversation', '60,000', '30%'),
        COPY.category('Memory', '6,000', '3%'),
        COPY.category('Attachments', '4,000', '2%'),
        COPY.category('Free', '116,000', '58%'),
      ]),
    );
    expect(panel.textContent).toContain(COPY.reported('80,500'));
    expect(panel.querySelector('[data-testid="context-window-total"]')).toBeNull();
  });

  test('ends with the chat’s total in the page’s words, a comma between tokens and cost', async () => {
    const { container, findByTestId } = render(ChatContextMeter, {
      props: {
        report: contextReportOf(
          REPORT,
          contextTotalOf([{ usage: { totalTokens: 118_400, costUsd: 0.31 } }]),
        ),
        labels: contextMeterLabels(undefined),
      },
    });

    await fireEvent.click(trigger(container));

    const totalElement = await findByTestId('context-window-total');
    const total = totalElement.textContent?.trim();
    expect(total).toBe('Used in total: 118,400 tokens, $0.31');
    expect(total).not.toContain(String.fromCodePoint(0xb7));
  });

  test('AC3: prints an incomplete estimate’s total as the footer (COR-3266)', async () => {
    const total = contextTotalOf([
      {
        usage: { totalTokens: 118_400, costUsd: 0.31, costBasis: 'mixed', costIncomplete: true },
      },
    ]);
    const { container, findByTestId } = render(ChatContextMeter, {
      props: { report: contextReportOf(REPORT, total), labels: contextMeterLabels(total) },
    });

    await fireEvent.click(trigger(container));

    const footer = await findByTestId('context-window-total');
    expect(footer.textContent?.trim()).toBe(
      'Used in total: 118,400 tokens, at least $0.31 (estimated)',
    );
  });

  test('draws its track with the contrast rule, so an empty window still reads as a meter in both themes (18c)', async () => {
    const css = await Bun.file(
      new URL(
        '../../../../../components/chat/src/lib/components/chat/usage/chat-usage.css',
        import.meta.url,
      ),
    ).text();
    const start = css.indexOf('.cinder-chat-context-meter__bar {');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(css.slice(start, css.indexOf('}', start))).toContain(
      'outline: 1px solid var(--cinder-border-contrast);',
    );
    const tokens = await Bun.file(
      new URL('../../../../../components/tokens/src/styles/tokens-base.css', import.meta.url),
    ).text();
    expect(tokens).toContain('--cinder-border-contrast:');
  });

  test('says the window is unavailable when the report could not be read, and shows nothing while it is being read', () => {
    const failed = mount(undefined, true);
    expect(failed.container.textContent).toContain(COPY.unavailable);
    cleanup();

    const pending = mount(undefined);
    expect(pending.container.textContent?.trim()).toBe('');
  });
});
