import { fireEvent, render } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';
import { Window, type DetachedWindowAPI } from 'happy-dom';

import type { WorkflowSummary } from '@lostgradient/weft';

import { router } from '~/src/lib/router.svelte.ts';
import WorkflowTable from './workflow-table.svelte';

function summary(overrides: Partial<WorkflowSummary> = {}): WorkflowSummary {
  return {
    id: 'wf_4a9f1234567890abcdef2c10',
    type: 'order-processing',
    status: 'running',
    version: '1',
    createdAt: Date.parse('2026-07-20T10:00:00.000Z'),
    updatedAt: Date.parse('2026-07-20T10:05:00.000Z'),
    ...overrides,
  };
}

function happyDomAPI(): DetachedWindowAPI {
  if (!(window instanceof Window)) {
    throw new Error('expected the test window to be backed by happy-dom');
  }
  return window.happyDOM;
}

describe('WorkflowTable — active-versus-bound badge (COR-15)', () => {
  test('marks only the row whose revision differs, with the whole word "Differs"', () => {
    const { getByText, queryByText } = render(WorkflowTable, {
      props: {
        rows: [
          summary({ id: 'wf_match', revision: 'rev-match' }),
          summary({ id: 'wf_differs', revision: 'rev-differs' }),
        ],
        revisionComparison: (_type: string, revision: string | undefined) =>
          revision === 'rev-match' ? 'active' : 'stale',
      },
    });

    // A matching row is the expected case, so it draws nothing rather than "Active" down the page.
    expect(queryByText('Active')).toBeNull();
    expect(getByText('Differs')).not.toBeNull();
  });

  test('shows no comparison badge for unknown comparisons or when no comparison is supplied', () => {
    const withUnknown = render(WorkflowTable, {
      props: {
        rows: [summary({ revision: 'rev-x' })],
        revisionComparison: () => 'unknown',
      },
    });
    expect(withUnknown.queryByText('Active')).toBeNull();
    expect(withUnknown.queryByText('Differs')).toBeNull();
    withUnknown.unmount();

    const without = render(WorkflowTable, { props: { rows: [summary({ revision: 'rev-x' })] } });
    expect(without.queryByText('Active')).toBeNull();
    expect(without.queryByText('Differs')).toBeNull();
  });
});

describe('WorkflowTable', () => {
  test('renders a row per workflow with status label and truncated id', async () => {
    const { getByText, getAllByText } = render(WorkflowTable, {
      props: { rows: [summary({ status: 'failed', type: 'payment-failing' })] },
    });

    expect(getByText('Failed')).not.toBeNull();
    // A cut type is also the text of its tooltip.
    expect(getAllByText('payment-failing').length).toBeGreaterThan(0);
    expect(getByText('wf_4a9f1…2c10')).not.toBeNull();
  });

  test('a row with revision defined renders a truncated monospace badge with the full id in its tooltip', async () => {
    const { getByText } = render(WorkflowTable, {
      props: { rows: [summary({ revision: 'order-processing-rev-abcdefghijk' })] },
    });

    expect(getByText('order-…hijk')).not.toBeNull();
    expect(
      getByText('Revision (exact executable artifact): order-processing-rev-abcdefghijk'),
    ).not.toBeNull();
  });

  test('a row with revision undefined renders an explicit "Unpinned" badge, never a blank cell', async () => {
    const { getByText } = render(WorkflowTable, {
      props: { rows: [summary()] },
    });

    expect(getByText('Unpinned')).not.toBeNull();
  });

  test('renders every tag as a badge', async () => {
    const { getAllByText } = render(WorkflowTable, {
      props: { rows: [summary({ tags: ['prod', 'nightly'] })] },
    });

    // A cut tag is also the text of its tooltip.
    expect(getAllByText('prod').length).toBeGreaterThan(0);
    expect(getAllByText('nightly').length).toBeGreaterThan(0);
  });

  test('the tags are the Type cell’s second line, and no column of their own', () => {
    const { container } = render(WorkflowTable, {
      props: { rows: [summary({ type: 'payments', tags: ['prod', 'nightly'] })] },
    });

    const headers = Array.from(container.querySelectorAll('thead th')).map((cell) =>
      cell.textContent?.trim(),
    );
    expect(headers).not.toContain('Tags');
    expect(headers).toContain('Updated');
    expect(container.querySelector('thead th[title]')).toBeNull();
    const row = container.querySelector('tbody tr') as HTMLElement;
    const typeCell = Array.from(row.querySelectorAll('td')).find((cell) =>
      cell.querySelector('.cinder-table__cell-text')?.textContent?.includes('payments'),
    ) as HTMLElement;
    const tags = Array.from(typeCell.querySelectorAll('.weft-workflows-table__tags .cinder-badge'));
    expect(tags.map((tag) => tag.textContent?.trim())).toEqual(['prod', 'nightly']);
    // The type text comes first, the tags after it.
    expect(
      typeCell
        .querySelector('.cinder-table__cell-text')
        ?.compareDocumentPosition(typeCell.querySelector('.weft-workflows-table__tags') as Node),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  test('renders agent-run provenance as a human link and hides its technical tag', () => {
    const row = summary({ id: 'agent-run-workflow', tags: ['origin:agent-run', 'prod'] });
    const { container, getByRole } = render(WorkflowTable, {
      props: {
        rows: [row],
        workflowOrigins: new Map([
          [row.id, { kind: 'agent-run' as const, agentId: 'journey-author', runId: 'calling-run' }],
        ]),
      },
    });

    expect(container.textContent).toContain("An agent's tool call, journey-author");
    expect(container.textContent).toContain('prod');
    expect(container.textContent).not.toContain('origin:agent-run');
    expect(getByRole('link', { name: 'Calling run' }).getAttribute('href')).toBe(
      '/runs/calling-run',
    );
  });

  test('an id containing URL delimiters navigates to the exact run route under its workflow', async () => {
    happyDomAPI().setURL('http://localhost/');
    router.navigate('/runs', { replace: true });
    const workflowId = 'wf/orders?region=west#retry';
    const { getByRole } = render(WorkflowTable, {
      props: { rows: [summary({ id: workflowId })] },
    });

    const link = getByRole('link');
    expect(link.getAttribute('href')).toBe(
      '/workflows/order-processing/runs/wf%2Forders%3Fregion%3Dwest%23retry',
    );
    await fireEvent.click(link);
    expect(router.current.params['run']).toBe(workflowId);
    expect(router.current.params['workflow']).toBe('order-processing');
  });

  test('a dot-only id is not normalized away by browser navigation', async () => {
    happyDomAPI().setURL('http://localhost/');
    router.navigate('/runs', { replace: true });
    const { getByRole } = render(WorkflowTable, {
      props: { rows: [summary({ id: '..' })] },
    });

    const link = getByRole('link');
    expect(link.getAttribute('href')).toBe(
      '/workflows/order-processing/runs/_?__weft_workflow_id=..',
    );
    await fireEvent.click(link);
    expect(router.current.params['run']).toBe('..');
  });

  test('no selection column when selectedIds is omitted', async () => {
    const { queryAllByRole } = render(WorkflowTable, { props: { rows: [summary()] } });

    expect(queryAllByRole('checkbox')).toHaveLength(0);
  });

  test('selection checkboxes call onSelectionChange with the updated set', async () => {
    let latest: Set<string> | undefined;
    const { getAllByRole } = render(WorkflowTable, {
      props: {
        rows: [
          summary({ id: 'wf_row_one_aaaaaaaaaaaaaaaa' }),
          summary({ id: 'wf_row_two_bbbbbbbbbbbbbbbb' }),
        ],
        selectedIds: new Set<string>(),
        onSelectionChange: (next: Set<string>) => {
          latest = next;
        },
      },
    });

    const checkboxes = getAllByRole('checkbox');
    // First checkbox is "select all"; row checkboxes follow.
    await fireEvent.click(checkboxes[1]!);

    expect(latest).toEqual(new Set(['wf_row_one_aaaaaaaaaaaaaaaa']));
  });

  test('select-all toggles every row', async () => {
    let latest: Set<string> | undefined;
    const rows = [
      summary({ id: 'wf_row_one_aaaaaaaaaaaaaaaa' }),
      summary({ id: 'wf_row_two_bbbbbbbbbbbbbbbb' }),
    ];
    const { getAllByRole } = render(WorkflowTable, {
      props: {
        rows,
        selectedIds: new Set<string>(),
        onSelectionChange: (next: Set<string>) => {
          latest = next;
        },
      },
    });

    const checkboxes = getAllByRole('checkbox');
    await fireEvent.click(checkboxes[0]!);

    expect(latest).toEqual(new Set(rows.map((r) => r.id)));
  });

  test('applies a "recently changed" class for ids in recentlyChangedIds', async () => {
    const { container } = render(WorkflowTable, {
      props: { rows: [summary()], recentlyChangedIds: new Set([summary().id]) },
    });

    expect(container.querySelector('.weft-workflows-table__row--recent')).not.toBeNull();
  });

  test("keeps the scoped-table width floor out of Health's stacked table", () => {
    const scoped = render(WorkflowTable, { props: { rows: [summary()] } });
    expect(scoped.container.querySelector('.weft-workflows-table--with-floor')).not.toBeNull();
    scoped.unmount();

    const health = render(WorkflowTable, { props: { rows: [summary()], stackTable: true } });
    expect(health.container.querySelector('.weft-workflows-table--with-floor')).toBeNull();
  });
});
