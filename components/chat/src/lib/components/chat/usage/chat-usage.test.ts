/**
 * The shared context meter, reply details and Branch action (COR-2726). The route tests in
 * Interborough pin the same behavior through the real `/chats/:chat` page; these pin it in Chat
 * itself, so a standalone consumer gets it too.
 */

/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { DEFAULT_CONTEXT_METER_LABELS, type ChatContextReport } from './context-meter.types.ts';
import { formatCompactTokens, formatTokens, windowUse } from './context-window.ts';
import {
  DEFAULT_REPLY_DETAILS_LABELS,
  type ChatReplyDetailsContent,
} from './reply-details.types.ts';

setupHappyDom();

const { render, cleanup, fireEvent } = await import('@testing-library/svelte');
const { default: ChatContextMeter } = await import('./chat-context-meter.svelte');
const { default: ChatReplyDetails } = await import('./chat-reply-details.svelte');
const { default: ChatBranchAction } = await import('./chat-branch-action.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const REPORT: ChatContextReport = {
  usedTokens: 84_000,
  maxTokens: 200_000,
  reportedTokens: 80_500,
  categories: [
    { id: 'system', label: 'Instructions', tokens: 4_000 },
    { id: 'tools', label: 'Tools', tokens: 10_000 },
    { id: 'messages', label: 'Messages', tokens: 60_000 },
    { id: 'memory', label: 'Memory', tokens: 6_000 },
    { id: 'attachments', label: 'Attachments', tokens: 4_000 },
  ],
};

function meterButton(container: HTMLElement): HTMLElement {
  const found = container.querySelector<HTMLElement>('button.cinder-chat-context-meter');
  if (found === null) throw new Error('The meter did not render.');
  return found;
}

describe('windowUse', () => {
  test('reads the share of the window, uncapped as a percent and capped as a drawing', () => {
    expect(windowUse(84_000, 200_000)).toMatchObject({ percent: 42, drawn: 0.42, tone: 'normal' });
    expect(windowUse(150_000, 200_000).tone).toBe('warning');
    expect(windowUse(190_000, 200_000).tone).toBe('danger');
    expect(windowUse(300_000, 200_000)).toMatchObject({ percent: 150, drawn: 1 });
  });

  test('warns from 70 percent and calls the window nearly full from 90', () => {
    expect(windowUse(69, 100).tone).toBe('normal');
    expect(windowUse(70, 100).tone).toBe('warning');
    expect(windowUse(89, 100).tone).toBe('warning');
    expect(windowUse(90, 100).tone).toBe('danger');
  });

  test('does not know a window of null or zero, and draws it empty', () => {
    for (const max of [null, 0]) {
      expect(windowUse(5_000, max)).toEqual({
        used: 5_000,
        max: null,
        percent: null,
        drawn: 0,
        tone: 'unknown',
      });
    }
  });

  test('formats tokens in full and as short numbers', () => {
    expect(formatTokens(84_000)).toBe('84,000');
    expect(formatCompactTokens(75_800)).toBe('76K');
    expect(formatCompactTokens(999)).toBe('999');
  });
});

describe('ChatContextMeter', () => {
  test('reads the share of the window, and names it in full on its button', () => {
    const { container } = render(ChatContextMeter, { props: { report: REPORT } });

    expect(container.querySelector('.cinder-chat-context-meter__reading')?.textContent).toBe('42%');
    expect(meterButton(container).getAttribute('aria-label')).toBe(
      DEFAULT_CONTEXT_METER_LABELS.trigger(42, '84,000', '200,000'),
    );
    expect(meterButton(container).getAttribute('data-tone')).toBe('normal');
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('42');
  });

  test('reads "<1%" for some tokens in a huge window, and gives a part too small to round that share', async () => {
    const { container, findByTestId } = render(ChatContextMeter, {
      props: {
        report: {
          usedTokens: 1_877,
          maxTokens: 1_000_000,
          reportedTokens: null,
          categories: [
            { id: 'system', label: 'Instructions', tokens: 1_500 },
            { id: 'messages', label: 'Messages', tokens: 377 },
          ],
        },
      },
    });

    expect(container.querySelector('.cinder-chat-context-meter__reading')?.textContent).toBe('<1%');
    await fireEvent.click(meterButton(container));
    const panel = await findByTestId('context-window');
    expect(panel.querySelector('[data-category="system"]')?.textContent).toContain('<1%');
    expect(panel.querySelector('[data-category="free"]')?.textContent).toContain('100%');
  });

  test('reads 0% only for an empty window', () => {
    const { container } = render(ChatContextMeter, {
      props: { report: { ...REPORT, usedTokens: 0 } },
    });

    expect(container.querySelector('.cinder-chat-context-meter__reading')?.textContent).toBe('0%');
  });

  test('changes its tone as the window fills', async () => {
    const { container, rerender } = render(ChatContextMeter, { props: { report: REPORT } });

    await rerender({ report: { ...REPORT, usedTokens: 150_000 } });
    expect(meterButton(container).getAttribute('data-tone')).toBe('warning');
    await rerender({ report: { ...REPORT, usedTokens: 190_000 } });
    expect(meterButton(container).getAttribute('data-tone')).toBe('danger');
  });

  test('reads the token count, with an empty bar, when the window is not known', () => {
    const { container } = render(ChatContextMeter, {
      props: { report: { ...REPORT, maxTokens: null } },
    });

    expect(container.querySelector('.cinder-chat-context-meter__reading')?.textContent).toBe(
      '84K tokens',
    );
    expect(meterButton(container).getAttribute('data-tone')).toBe('unknown');
    expect(container.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('0');
  });

  test('opens to one segmented bar and a legend, each part with its tokens and share, free last', async () => {
    const { container, findByTestId } = render(ChatContextMeter, { props: { report: REPORT } });

    await fireEvent.click(meterButton(container));

    const panel = await findByTestId('context-window');
    expect(panel.textContent).toContain(DEFAULT_CONTEXT_METER_LABELS.summary('84,000', '200,000'));
    expect(
      [...panel.querySelectorAll('[data-category]')].map((row) =>
        row.getAttribute('data-category'),
      ),
    ).toEqual(['system', 'tools', 'messages', 'memory', 'attachments', 'free']);
    // Name, tokens and share are text in each legend row, so the colour is never the only cue.
    expect(
      [...panel.querySelectorAll('[data-category]')].map((row) =>
        [...row.querySelectorAll('span:not([aria-hidden])')].map((cell) => cell.textContent),
      ),
    ).toEqual([
      ['Instructions', '4,000', '2%'],
      ['Tools', '10,000', '5%'],
      ['Messages', '60,000', '30%'],
      ['Memory', '6,000', '3%'],
      ['Attachments', '4,000', '2%'],
      ['Free', '116,000', '58%'],
    ]);
    // One bar: a segment for each part, and no per-category meter.
    expect(panel.querySelectorAll('[role="meter"]')).toHaveLength(0);
    const bar = panel.querySelector('.cinder-chat-context-window__bar');
    expect(bar?.getAttribute('role')).toBe('img');
    expect(
      [...(bar?.querySelectorAll('.cinder-chat-context-window__segment') ?? [])].map((segment) =>
        segment.getAttribute('data-series'),
      ),
    ).toEqual(['1', '2', '3', '4', '5', 'free']);
    expect(bar?.getAttribute('aria-label')).toBe(
      'What fills the window: Instructions, 4,000 tokens, 2%; Tools, 10,000 tokens, 5%; Messages, 60,000 tokens, 30%; Memory, 6,000 tokens, 3%; Attachments, 4,000 tokens, 2%; Free, 116,000 tokens, 58%',
    );
    expect(panel.textContent).toContain('The provider counted 80,500 input tokens');
    expect(panel.querySelector('[data-testid="context-window-total"]')).toBeNull();
  });

  test('leaves out free capacity when the window is not known, and none when the chat overflows it', async () => {
    const unknown = render(ChatContextMeter, {
      props: { report: { ...REPORT, maxTokens: null } },
    });
    await fireEvent.click(meterButton(unknown.container));
    const unknownPanel = await unknown.findByTestId('context-window');
    expect(unknownPanel.querySelector('[data-category="free"]')).toBeNull();
    cleanup();

    const over = render(ChatContextMeter, {
      props: { report: { ...REPORT, usedTokens: 84_000, maxTokens: 50_000 } },
    });
    await fireEvent.click(meterButton(over.container));
    const overPanel = await over.findByTestId('context-window');
    expect(overPanel.querySelector('[data-category="free"]')?.textContent).toContain('0');
    expect(
      overPanel.querySelector('.cinder-chat-context-window__segment[data-series="free"]'),
    ).toBeNull();
  });

  test('prints the total footer with the host’s cost, or says why there is none', async () => {
    const priced = render(ChatContextMeter, {
      props: { report: { ...REPORT, total: { tokens: 118_400, cost: '$0.31' } } },
    });
    await fireEvent.click(meterButton(priced.container));
    const pricedPanel = await priced.findByTestId('context-window');
    expect(
      pricedPanel.querySelector('[data-testid="context-window-total"]')?.textContent?.trim(),
    ).toBe('Used in total: 118,400 tokens, $0.31');
    cleanup();

    const unpriced = render(ChatContextMeter, {
      props: { report: { ...REPORT, total: { tokens: 900, cost: null } } },
    });
    await fireEvent.click(meterButton(unpriced.container));
    const totalElement = await unpriced.findByTestId('context-window-total');
    const text = totalElement.textContent ?? '';
    expect(text).toContain('Used in total: 900 tokens');
    expect(text).toContain('cost unknown');
    expect(text).not.toContain('$0.00');
    expect(text).not.toContain(String.fromCodePoint(0xb7));
  });

  test('says the provider has not counted yet when no count was reported', async () => {
    const { container, findByTestId } = render(ChatContextMeter, {
      props: { report: { ...REPORT, reportedTokens: null } },
    });

    await fireEvent.click(meterButton(container));

    const panel = await findByTestId('context-window');
    expect(panel.textContent).toContain(DEFAULT_CONTEXT_METER_LABELS.notReported);
  });

  test('translates every word through the labels', () => {
    const { container } = render(ChatContextMeter, {
      props: {
        report: REPORT,
        labels: {
          ...DEFAULT_CONTEXT_METER_LABELS,
          reading: (percent: number | null) => `${String(percent)} por ciento`,
          trigger: () => 'Ventana de contexto',
        },
      },
    });

    expect(meterButton(container).getAttribute('aria-label')).toBe('Ventana de contexto');
    expect(container.querySelector('.cinder-chat-context-meter__reading')?.textContent).toBe(
      '42 por ciento',
    );
  });

  test('says the window is unavailable when the report could not be read, and nothing while it is read', () => {
    const failed = render(ChatContextMeter, { props: { report: undefined, failed: true } });
    expect(failed.container.textContent).toContain(DEFAULT_CONTEXT_METER_LABELS.unavailable);
    cleanup();

    const pending = render(ChatContextMeter, { props: { report: undefined } });
    expect(pending.container.textContent?.trim()).toBe('');
  });

  test('draws its track with the contrast rule, so an empty window still reads as a meter', async () => {
    const css = await Bun.file(new URL('./chat-usage.css', import.meta.url)).text();
    const start = css.indexOf('.cinder-chat-context-meter__bar {');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(css.slice(start, css.indexOf('}', start))).toContain(
      'outline: 1px solid var(--cinder-border-contrast);',
    );
  });
});

const FULL: ChatReplyDetailsContent = {
  why: {
    reason: 'Lowest cost',
    detail: 'Two models fit and this one costs less',
    passedOver: ['anthropic/opus: not allowed by the model policy'],
  },
  saw: { messages: '2 messages', truncated: true, sources: ['memory: included'] },
  usage: [
    { kind: 'Input', tokens: '1,000' },
    { kind: 'Total', tokens: '1,200' },
  ],
  cost: '$0.12',
};

async function openReplyDetails(
  content: ChatReplyDetailsContent,
  extra: Record<string, unknown> = {},
): Promise<{ panel: HTMLElement; container: HTMLElement }> {
  const view = render(ChatReplyDetails, { props: { content, ...extra } });
  const trigger = [...view.container.querySelectorAll<HTMLElement>('button')].find(
    (button) => button.textContent?.trim() === 'Reply details',
  );
  if (trigger === undefined) throw new Error('The reply offers no details.');
  await fireEvent.click(trigger);
  return { panel: await view.findByTestId('reply-details'), container: view.container };
}

describe('ChatReplyDetails', () => {
  test('draws its words in an element of its own, so the narrowest line can keep the chevron alone (COR-3316)', () => {
    const view = render(ChatReplyDetails, { props: { content: FULL } });
    const trigger = view.container.querySelector('.cinder-chat-reply-details__trigger');
    expect(trigger?.querySelector('.cinder-chat-reply-details__label')?.textContent).toBe(
      'Reply details',
    );
    // Drawn as the chevron alone, it still has a tooltip and its name.
    expect(trigger?.closest('.cinder-tooltip-wrapper')).not.toBeNull();
    expect(trigger?.getAttribute('aria-label')).toBe('Reply details');
  });

  test('prints why, what the model saw and what the run used, with its cost beside the tokens', async () => {
    const { panel } = await openReplyDetails(FULL);

    expect(panel.querySelector('[data-part="why"]')?.textContent).toContain('Lowest cost');
    expect(panel.querySelector('[data-part="why"]')?.textContent).toContain('anthropic/opus');
    expect(panel.querySelector('[data-part="saw"]')?.textContent).toContain('2 messages');
    expect(panel.querySelector('[data-part="saw"]')?.textContent).toContain('memory: included');
    expect(panel.querySelector('[data-part="usage"]')?.textContent).toContain('1,200');
    expect(panel.querySelector('[data-testid="reply-cost"]')?.textContent).toBe('$0.12');
  });

  test('prints one billing source line for each value the host gives, after the cost', async () => {
    const { panel } = await openReplyDetails({
      ...FULL,
      billingSources: ['Your API key', 'Subscription plan'],
    });

    const list = panel.querySelector('[data-part="usage"] dl');
    const lines = [...(list?.children ?? [])].map((element) => element.textContent);
    expect(lines.slice(-5)).toEqual([
      'Cost',
      '$0.12',
      'Billing source',
      'Your API key',
      'Subscription plan',
    ]);
  });

  test('prints the billing source of a run with nothing else to say of its usage', async () => {
    const { panel } = await openReplyDetails({
      ...FULL,
      usage: [],
      cost: undefined,
      billingSources: ['Your API key'],
    });

    expect(panel.querySelector('[data-part="usage"]')?.textContent).toContain('Your API key');
    expect(panel.textContent).not.toContain('Cost');
  });

  test('is not empty when a billing source is all there is (COR-3266)', async () => {
    const { panel } = await openReplyDetails({
      model: undefined,
      why: undefined,
      saw: undefined,
      usage: [],
      cost: undefined,
      billingSources: ['Your API key'],
    });

    expect(panel.querySelector('[data-part="usage"]')?.textContent).toContain('Your API key');
    expect(panel.textContent).not.toContain(DEFAULT_REPLY_DETAILS_LABELS.emptyTitle);
  });

  test('prints the default word for billing source when a host’s labels name none', async () => {
    const { billingSource: _unnamed, ...labels } = DEFAULT_REPLY_DETAILS_LABELS;
    const { panel } = await openReplyDetails(
      { ...FULL, billingSources: ['Your API key'] },
      { labels },
    );

    expect(panel.textContent).toContain('Billing source');
  });

  test('prints no cost line for a run with none, and never $0.00 (the cost is unknown, not free)', async () => {
    const { panel } = await openReplyDetails({ ...FULL, cost: undefined });

    expect(panel.querySelector('[data-testid="reply-cost"]')).toBeNull();
    expect(panel.textContent).not.toContain('Cost');
    expect(panel.textContent).not.toContain('$');
    expect(panel.querySelector('[data-part="usage"]')?.textContent).toContain('1,200');
  });

  test('prints no usage section at all when the run carried neither tokens nor cost', async () => {
    const { panel } = await openReplyDetails({ ...FULL, usage: [], cost: undefined });

    expect(panel.querySelector('[data-part="usage"]')).toBeNull();
  });

  test('names the model first when the host gives it', async () => {
    const { panel } = await openReplyDetails({ ...FULL, model: 'Claude Sonnet 5.5' });
    const parts = [...panel.querySelectorAll('[data-part]')].map((part) =>
      part.getAttribute('data-part'),
    );
    expect(parts[0]).toBe('model');
    expect(panel.querySelector('[data-part="model"]')?.textContent).toContain('Claude Sonnet 5.5');
  });

  test('prints the model alone when that is all the host has, not the empty state', async () => {
    const { panel: alone } = await openReplyDetails({
      model: 'Claude Sonnet 5.5',
      why: undefined,
      saw: undefined,
      usage: [],
      cost: undefined,
    });
    expect(alone.textContent).not.toContain('No details were recorded');
    expect(alone.querySelector('[data-part="model"]')?.textContent).toContain('Model');
  });

  test('leaves out the plan and the context when the host recorded none', async () => {
    const { panel } = await openReplyDetails({ ...FULL, why: undefined, saw: undefined });

    expect(panel.querySelector('[data-part="why"]')).toBeNull();
    expect(panel.querySelector('[data-part="saw"]')).toBeNull();
    expect(panel.querySelector('[data-part="usage"]')).not.toBeNull();
  });

  test('says nothing was recorded when there is nothing to print', async () => {
    const { panel } = await openReplyDetails({
      why: undefined,
      saw: undefined,
      usage: [],
      cost: undefined,
    });

    expect(panel.textContent).toContain('No details were recorded');
  });

  test('shows a loading status while the host reads the details', async () => {
    const { panel } = await openReplyDetails(FULL, { pending: true });

    expect(panel.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe(
      'Reading the reply details',
    );
    expect(panel.querySelector('[data-part]')).toBeNull();
  });

  test('says the read failed and offers the retry the host gave', async () => {
    let retried = 0;
    const { panel } = await openReplyDetails(FULL, {
      failed: true,
      onRetry: () => (retried += 1),
    });

    expect(panel.textContent).toContain('Reply details are unavailable');
    const retry = [...panel.querySelectorAll<HTMLElement>('button')].find(
      (button) => button.textContent?.trim() === 'Try again',
    );
    expect(retry).toBeDefined();
    await fireEvent.click(retry as HTMLElement);
    await waitUntil(() => retried === 1);
  });
});

describe('the tooltip of Branch and Reply details (COR-3316)', () => {
  /** A control drawn in a reply's line, which says what it gave up in `data-compact`. */
  function inLine(draw: (target: HTMLElement) => void): HTMLElement {
    const line = document.createElement('div');
    line.className = 'chat-message-line';
    document.body.append(line);
    draw(line);
    return line;
  }
  const tooltips = (line: HTMLElement) => line.querySelectorAll('[role="tooltip"]').length;
  const settled = async (): Promise<void> => {
    await Promise.resolve();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  };

  test('is offered only while the control is drawn as a glyph', async () => {
    const branch = inLine((target) => {
      render(ChatBranchAction, {
        props: { messageId: 'a1', ariaLabel: 'Branch from here', onBranch: () => {} },
        target,
      });
    });
    const details = inLine((target) => {
      render(ChatReplyDetails, { props: { content: FULL }, target });
    });
    await settled();
    // Every word is drawn: no tooltip repeats them.
    expect(tooltips(branch)).toBe(0);
    expect(tooltips(details)).toBe(0);

    // Reply details gave up its words: it has a tooltip, and Branch, still worded, has none.
    branch.dataset['compact'] = 'details';
    details.dataset['compact'] = 'details';
    await settled();
    expect(tooltips(details)).toBe(1);
    expect(tooltips(branch)).toBe(0);

    // Branch gave up its word too.
    branch.dataset['compact'] = 'all';
    await settled();
    expect(tooltips(branch)).toBe(1);

    // The column grew back: the words are back, and so is no tooltip.
    delete branch.dataset['compact'];
    delete details.dataset['compact'];
    await settled();
    expect(tooltips(branch)).toBe(0);
    expect(tooltips(details)).toBe(0);
  });
});

describe('ChatBranchAction', () => {
  test('hands the message back when pressed, and names where the branch starts', async () => {
    const branched: (string | null)[] = [];
    const { getByRole } = render(ChatBranchAction, {
      props: {
        messageId: 'a1',
        label: 'Branch',
        ariaLabel: 'Branch from here',
        onBranch: (id: string | null) => branched.push(id),
      },
    });

    await fireEvent.click(getByRole('button', { name: 'Branch from here' }));

    expect(branched).toEqual(['a1']);
  });

  test('draws its word in an element of its own, so a narrow line can keep the glyph alone (COR-3316)', () => {
    const { getByRole } = render(ChatBranchAction, {
      props: {
        messageId: 'a1',
        label: 'Branch',
        ariaLabel: 'Branch from here',
        onBranch: () => {},
      },
    });

    // Drawn as the glyph alone, it still has a tooltip.
    expect(
      getByRole('button', { name: 'Branch from here' }).closest('.cinder-tooltip-wrapper'),
    ).not.toBeNull();
    const word = getByRole('button', { name: 'Branch from here' }).querySelector(
      '.cinder-chat-branch-action__label',
    );
    expect(word?.textContent).toBe('Branch');
  });

  test('hands back null for a branch from before the first message', async () => {
    const branched: (string | null)[] = [];
    const { getByRole } = render(ChatBranchAction, {
      props: {
        messageId: null,
        ariaLabel: 'Branch before this message',
        onBranch: (id: string | null) => branched.push(id),
      },
    });

    await fireEvent.click(getByRole('button', { name: 'Branch before this message' }));

    expect(branched).toEqual([null]);
  });

  test('does nothing while a branch is being made', async () => {
    const branched: (string | null)[] = [];
    const { getByRole } = render(ChatBranchAction, {
      props: {
        messageId: 'a1',
        disabled: true,
        onBranch: (id: string | null) => branched.push(id),
      },
    });

    const button = getByRole('button', { name: 'Branch' }) as HTMLButtonElement;
    await fireEvent.click(button);

    expect(button.disabled).toBe(true);
    expect(branched).toEqual([]);
  });
});
