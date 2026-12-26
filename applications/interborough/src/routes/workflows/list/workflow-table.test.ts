import { fireEvent, render } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';
import { Window, type DetachedWindowAPI } from 'happy-dom';
import { flushSync } from 'svelte';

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
  test('names the workflow in words, or leads with when each run started when every row is one workflow', () => {
    const { container, rerender } = render(WorkflowTable, { props: { rows: [summary()] } });
    const link = () => container.querySelector<HTMLElement>('.weft-workflows-table__run-link');
    // The hidden identifier tells apart the links of a stacked list, where many runs share a name.
    expect(link()?.textContent).toBe(`Order processing, ${summary().id}`);
    expect(link()?.title).toBe('order-processing');
    void rerender({ rows: [summary()], oneType: true });
    flushSync();
    expect(link()?.textContent).toMatch(/\d{1,2}:\d{2}/);
    expect(container.querySelector('thead')?.textContent).toContain('Started');
  });

  test('says where a failed run stopped, and hides the tag of the system’s own schedule', () => {
    const { container } = render(WorkflowTable, {
      props: {
        rows: [
          summary({ status: 'failed', failedStep: { index: 1, label: 'Charge card' } }),
          summary({ id: 'wf_tick', tags: ['origin:system', 'schedule:tick'] }),
          summary({ id: 'wf_person', tags: ['schedule:nightly'] }),
        ],
      },
    });
    expect(
      container.querySelector('.weft-workflows-table__status-words')?.textContent?.trim(),
    ).toMatch(/^Failed\s+at the Charge card step$/);
    const tags = [...container.querySelectorAll('.weft-workflows-table__tag')];
    expect(tags.map((tag) => tag.textContent?.trim())).toEqual(['schedule:nightly']);
  });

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
  test('renders a row per workflow with status label, the type in words as its name, and the whole id', async () => {
    const { getByText, getByRole, container } = render(WorkflowTable, {
      props: { rows: [summary({ status: 'failed', type: 'payment-failing' })] },
    });

    expect(getByText('Failed')).not.toBeNull();
    // The name leads the row and links to the run; the identifier is whole in the markup, cut only by the styles.
    expect(getByRole('link', { name: /^Payment failing\s*, wf_/ })).not.toBeNull();
    const id = container.querySelector('.weft-workflows-table__id');
    expect(id?.textContent).toBe('wf_4a9f1234567890abcdef2c10');
    expect(id?.getAttribute('title')).toBe('wf_4a9f1234567890abcdef2c10');
    expect(container.textContent).not.toContain('…');
  });

  test('the run identifier keeps its last characters apart, so only its start gives way', () => {
    const { container } = render(WorkflowTable, {
      props: { rows: [summary({ id: 'release-notes:run-1' }), summary({ id: 'run-1' })] },
    });

    const starts = Array.from(container.querySelectorAll('.weft-workflows-table__id-start'));
    expect(starts.map((start) => start.textContent)).toEqual(['release-not', '']);
    expect(starts.map((start) => start.parentElement?.textContent)).toEqual([
      'release-notes:run-1',
      'run-1',
    ]);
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

  test('renders every tag whole as a chip', async () => {
    const longTag = `release-candidate:${'4'.repeat(40)}`;
    const { getByText } = render(WorkflowTable, {
      props: { rows: [summary({ tags: ['prod', 'nightly', longTag] })] },
    });

    expect(getByText('prod')).not.toBeNull();
    expect(getByText('nightly')).not.toBeNull();
    // A long tag is the chip's whole text, never cut to a stub.
    expect(getByText(longTag).textContent).toBe(longTag);
  });

  test('says what started a run in words, and lists none of the system’s tags', () => {
    const { container, getAllByText } = render(WorkflowTable, {
      props: {
        rows: [
          summary({
            id: 'by-chat',
            tags: [`bureau-steering-run:${'4'.repeat(40)}`, 'origin:chat', 'prod'],
          }),
          summary({ id: 'by-schedule', tags: ['origin:system'] }),
          summary({ id: 'by-parent', tags: ['origin:parent', 'origin-parent:run-1'] }),
          summary({ id: 'unknown', tags: ['origin:elsewhere'] }),
        ],
      },
    });

    // Said beside the status in a stacked row and under the ID in a wide one; the styles show one.
    expect(getAllByText('Started by a chat')).toHaveLength(2);
    expect(getAllByText('Started by Interborough')).toHaveLength(2);
    expect(getAllByText('Started by a workflow')).toHaveLength(2);
    const chips = [...container.querySelectorAll('.weft-workflows-table__tag')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['prod']);
    expect(container.textContent).not.toContain('origin');
    expect(container.textContent).not.toContain('bureau-steering-run');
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
    const typeCell = container.querySelector(
      'tbody th.weft-workflows-table__run-name',
    ) as HTMLElement;
    const tags = Array.from(typeCell.querySelectorAll('.weft-workflows-table__tags > *'));
    expect(tags.map((tag) => tag.textContent?.trim())).toEqual(['prod', 'nightly']);
    // The type's name comes first, the tags after it.
    expect(
      (typeCell.querySelector('a') as Node).compareDocumentPosition(
        typeCell.querySelector('.weft-workflows-table__tags') as Node,
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(typeCell.querySelector('a')?.textContent).toMatch(/^Payments, /);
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

  test('a table that gains selection after mounting gives every row its checkbox cell', async () => {
    const rows = [summary(), summary({ id: 'wf_second' })];
    const { container, rerender } = render(WorkflowTable, { props: { rows } });

    const assertColumns = (selectable: boolean) => {
      const headers = [...container.querySelectorAll('thead th')];
      expect(headers.slice(selectable ? 1 : 0).map((header) => header.textContent?.trim())).toEqual(
        ['Status', 'Type', 'Workflow ID', 'Revision', 'Updated'],
      );
      expect(headers).toHaveLength(selectable ? 6 : 5);
      if (selectable) expect(headers[0]?.querySelector('input[type="checkbox"]')).not.toBeNull();
      const renderedRows = [...container.querySelectorAll('tbody tr')];
      expect(renderedRows).toHaveLength(2);
      for (const row of renderedRows) {
        expect(row.children).toHaveLength(headers.length);
        if (selectable) {
          expect(row.children[0]?.querySelector('input[type="checkbox"]')).not.toBeNull();
        }
        expect(row.children[selectable ? 2 : 1]?.getAttribute('scope')).toBe('row');
      }
    };

    assertColumns(false);
    await rerender({ rows, selectedIds: new Set<string>(), onSelectionChange: () => {} });
    assertColumns(true);
    await rerender({ rows, selectedIds: undefined, onSelectionChange: undefined });
    assertColumns(false);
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

  test('names the workflow first among the columns after Status, then its identifier', () => {
    const { container } = render(WorkflowTable, { props: { rows: [summary()] } });

    const headers = Array.from(container.querySelectorAll('thead th')).map((cell) =>
      cell.textContent?.trim(),
    );
    expect(headers.indexOf('Type')).toBeLessThan(headers.indexOf('Workflow ID'));
    expect(headers.indexOf('Status')).toBeLessThan(headers.indexOf('Type'));
    expect(container.querySelector('.weft-workflows-table--with-floor')).toBeNull();
  });
});
