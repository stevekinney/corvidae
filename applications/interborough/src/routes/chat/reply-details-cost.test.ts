/**
 * What a run cost, in a reply's details (COR-2525): the popover prints the cost beside the tokens
 * when the run's terminal event carried one, writes an amount under one cent as `< $0.01`, and
 * prints nothing at all for a run that has no cost, never `$0.00`.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { COST_COPY } from '~/src/application/copy/cost.ts';
import { NO_KEY_CASES } from '~/src/lib/format/no-key-cases.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient } from '~/src/lib/query.ts';
import { bureau } from '~/src/lib/route-component.test-support.ts';
import ReplyDetails from './reply-details.svelte';
import type { RunUsage } from './run-wiring.ts';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const COPY = CHAT_COPY.replyDetails;

const STEP = {
  step: 1,
  messageId: 'run-1:step:1',
  contextEpochId: null,
  planReason: { code: 'pinned', detail: 'The agent names its model', rejected: [] },
  hasEffectiveContext: false,
  effectiveContext: null,
};

async function openDetails(usage: RunUsage | undefined): Promise<HTMLElement> {
  const served = bureau({ 'bureau.tasks.inspect': () => ({ steps: [STEP] }) });
  restore = served.restore;
  const { container, findByTestId } = render(QueryPage, {
    props: {
      page: ReplyDetails,
      pageProps: { runId: 'run-1', step: 1, ...(usage === undefined ? {} : { usage }) },
      client: createQueryClient(),
    },
  } as never);
  const trigger = [...container.querySelectorAll<HTMLElement>('button')].find(
    (button) => button.textContent?.trim() === COPY.action,
  );
  if (trigger === undefined) throw new Error('The reply offers no details.');
  await fireEvent.click(trigger);
  const panel = await findByTestId('reply-details');
  await waitFor(() => expect(panel.textContent).toContain(COPY.planReasons.pinned));
  return panel;
}

describe('the cost in a reply’s details', () => {
  test('AC1: reads the run’s cost beside its tokens', async () => {
    const panel = await openDetails({ totalTokens: 1200, costUsd: 0.1234 });

    expect(panel.querySelector('[data-part="usage"]')?.textContent).toContain(COST_COPY.label);
    expect(panel.querySelector('[data-testid="reply-cost"]')?.textContent).toBe('$0.12');
    expect(panel.textContent).toContain('1,200');
  });

  test('AC5: says a cost under one cent as `< $0.01`', async () => {
    const panel = await openDetails({ totalTokens: 40, costUsd: 0.002 });

    expect(panel.querySelector('[data-testid="reply-cost"]')?.textContent).toBe('< $0.01');
  });

  test('AC4: prints no cost for a run with none, and never `$0.00`', async () => {
    const withTokens = await openDetails({ totalTokens: 1200 });

    expect(withTokens.querySelector('[data-testid="reply-cost"]')).toBeNull();
    expect(withTokens.textContent).not.toContain(COST_COPY.label);
    expect(withTokens.textContent).not.toContain('$');
  });

  test('AC4: prints no usage section at all for a run the page did not watch end', async () => {
    const panel = await openDetails(undefined);

    expect(panel.querySelector('[data-part="usage"]')).toBeNull();
    expect(panel.textContent).not.toContain('$');
  });
});

/** The usage list's terms and values, in the order a reader meets them. */
const usageLines = (panel: HTMLElement): (string | undefined)[] =>
  [...(panel.querySelector('[data-part="usage"] dl')?.children ?? [])].map((element) =>
    element.textContent?.trim(),
  );

describe('who a reply’s run billed, and how exact its figures are (row 16l, COR-3266)', () => {
  test('AC2: reads the cost text and then the billing source', async () => {
    const panel = await openDetails({
      totalTokens: 1200,
      costUsd: 0.12,
      costBasis: 'estimated',
      costIncomplete: true,
      billing: ['api-key', 'plan'],
    });

    expect(usageLines(panel).slice(-5)).toEqual([
      COST_COPY.label,
      'At least $0.12 (estimated)',
      'Billing source',
      'Your API key',
      'Subscription plan',
    ]);
  });

  test('AC2: says a plan run’s price is unknown, and names the plan', async () => {
    const panel = await openDetails({ costIncomplete: true, billing: ['plan'] });

    expect(usageLines(panel)).toEqual([
      COST_COPY.label,
      'Price unknown',
      'Billing source',
      'Subscription plan',
    ]);
  });

  test.each(NO_KEY_CASES)('says $record', async ({ usage, cost, sources }) => {
    const { costUsd, costBasis, costIncomplete, billing } = usage;
    const panel = await openDetails({
      ...(costUsd === null ? {} : { costUsd }),
      ...(costBasis === undefined ? {} : { costBasis }),
      ...(costIncomplete === undefined ? {} : { costIncomplete }),
      ...(billing === undefined ? {} : { billing }),
    });

    expect(usageLines(panel)).toEqual([COST_COPY.label, cost, 'Billing source', ...sources]);
  });

  test('AC2: names no billing source when it is not recorded, or only unknown', async () => {
    const panel = await openDetails({ totalTokens: 10, costUsd: 0.12, billing: ['unknown'] });

    expect(panel.textContent).not.toContain('Billing source');
  });

  test('AC2: leaves only the disclosure’s own words under the reply', async () => {
    const served = bureau({ 'bureau.tasks.inspect': () => ({ steps: [STEP] }) });
    restore = served.restore;
    const { container } = render(QueryPage, {
      props: {
        page: ReplyDetails,
        pageProps: { runId: 'run-1', step: 1, usage: { costUsd: 0.12, billing: ['api-key'] } },
        client: createQueryClient(),
      },
    } as never);

    expect(container.textContent?.trim()).toBe(COPY.action);
  });

  test('AC15: reads a count that was not stated as unknown, or as a floor', async () => {
    const panel = await openDetails({
      inputTokens: 0,
      outputTokens: 1200,
      totalTokens: 1200,
      tokensUnstated: true,
    });

    expect(usageLines(panel)).toEqual([
      'Input',
      'Unknown',
      'Output',
      'At least 1,200',
      'Total',
      'At least 1,200',
    ]);
  });

  test('AC14: prints no connection or account a usage happens to carry', async () => {
    const usage = {
      costUsd: 0.12,
      billing: ['api-key'],
      connectionId: 'connection-sentinel-4471',
      account: 'account-sentinel@example.test',
    } as RunUsage;

    const panel = await openDetails(usage);

    expect(panel.textContent).not.toContain('sentinel');
  });
});
