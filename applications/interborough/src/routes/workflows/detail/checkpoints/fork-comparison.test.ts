import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';
import { getDisclosure } from '../../../../lib/disclosure.test-support.ts';

import { rejectionOf } from '@lostgradient/testing';
import { HttpClient, HttpClientError } from '@lostgradient/weft';

import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { fetchForkComparison, fetchForkPreview } from './fork-comparison-data.ts';
import ForkComparisonHarness from './fork-comparison.test-harness.svelte';
import { forkOperations, previewAnswer } from './fork-comparison.test-support.ts';
import { isForkRevisionConflict } from './fork-revision-picker.ts';

type Page = Awaited<ReturnType<ReturnType<typeof forkOperations>['weft.workflows.compare']>>;

function side(overrides: Record<string, string | undefined> = {}) {
  return {
    operationType: 'activity',
    label: 'issueTicket',
    status: 'completed' as const,
    input: '{"order":"ord_1"}',
    output: '{"ticket":{"id":1,"lane":"north"},"cents":4999}',
    ...overrides,
  };
}

/** A fork of `wf-1` at checkpoint step 2: step 0 is shared, step 1 differs in its output, step 2 is the same. */
function comparisonPage(overrides: Partial<Page> = {}): Page {
  return {
    workflowId: 'wf-fork',
    sourceWorkflowId: 'wf-1',
    forkPoint: 2,
    steps: [
      {
        index: 0,
        shared: true,
        source: side({ label: 'reserveStock' }),
        fork: side({ label: 'reserveStock' }),
      },
      {
        index: 1,
        shared: false,
        source: side(),
        fork: side({ output: '{"ticket":{"id":2,"lane":"north"},"cents":4999}' }),
      },
      {
        index: 2,
        shared: false,
        source: side({ label: 'notify' }),
        fork: side({ label: 'notify' }),
      },
    ],
    ...overrides,
  };
}

function client(
  compare: (input: { workflowId: string; limit?: number; cursor?: string }) => Promise<Page>,
) {
  return { operations: forkOperations({ compare }) };
}

describe('ForkComparison', () => {
  test('shows the shared steps collapsed and the steps the fork ran again, marked by kind', async () => {
    const { getByText, container, queryByText } = render(ForkComparisonHarness, {
      props: { client: client(async () => comparisonPage()), workflowId: 'wf-fork' },
    });

    await waitFor(() => expect(getByText('1 step the same as the source')).not.toBeNull());
    expect(
      getByText(/Forked from checkpoint step 2\. The steps before it keep the source’s results/),
    ).not.toBeNull();
    // The shared step is behind the collapsed disclosure, not among the steps the fork ran again.
    expect(container.querySelector('[data-compared-step="0"]')).toBeNull();
    expect(queryByText('Step 1, reserveStock')).toBeNull();
    await fireEvent.click(getDisclosure(container, '1 step the same as the source'));
    expect(getByText('Step 1, reserveStock')).not.toBeNull();
    // One word for "nothing differs", on a kept step and on a step that ran again the same.
    expect(container.querySelector('[data-shared-step="0"]')?.textContent).toContain('Same');
    expect(
      container.querySelector('[data-compared-step="2"] .cinder-badge')?.textContent?.trim(),
    ).toBe('Same');
    expect(container.textContent).not.toContain('Shared');

    const changed = container.querySelector('[data-compared-step="1"]');
    expect(changed?.getAttribute('data-kind')).toBe('changed');
    expect(changed?.textContent).toContain('Step 2, issueTicket');
    expect(changed?.textContent).toContain('Changed');
    expect(changed?.textContent).toContain('Differs in output');
    expect(container.querySelector('[data-compared-step="2"]')?.getAttribute('data-kind')).toBe(
      'unchanged',
    );
  });

  test('selecting a changed step shows its output difference in the diff viewer', async () => {
    const { getByText, getByRole, container } = render(ForkComparisonHarness, {
      props: { client: client(async () => comparisonPage()), workflowId: 'wf-fork' },
    });
    await waitFor(() => expect(container.querySelector('[data-compared-step="1"]')).not.toBeNull());
    expect(getByText('Select a step')).not.toBeNull();

    await fireEvent.click(getByRole('button', { name: /Step 2, issueTicket/ }));

    const detail = container.querySelector('[data-compared-detail="1"]');
    expect(detail).not.toBeNull();
    // The input is the same in both runs and says so; the output is a structural diff.
    expect(getByText('The input is the same in both runs.')).not.toBeNull();
    const diff = detail?.querySelector('[role="group"][aria-label="Output differences, step 2"]');
    expect(diff).not.toBeNull();
    // The changed value is read at its depth: `ticket` holds an `id` that went from 1 to 2.
    const changed = [...(diff?.querySelectorAll('[data-cinder-diff-kind="changed"]') ?? [])];
    expect(
      changed.map((row) => row.querySelector('.cinder-json-diff-viewer__key')?.textContent),
    ).toContain('id');
    expect(diff?.textContent).toContain('1 → 2');
    // The unchanged `cents` entry sits behind the viewer's collapsed control, not among the changes.
    expect(diff?.querySelector('[data-cinder-diff-kind="unchanged"]')).toBeNull();
  });

  test('reads an input and an output that are not JSON as the text they are', async () => {
    const page = comparisonPage({
      steps: [
        {
          index: 1,
          shared: false,
          source: side({ input: 'undefined', output: undefined }),
          fork: side({ input: '[Redacted]', output: '"done"' }),
        },
      ],
    });
    const { getByRole, getByText, container } = render(ForkComparisonHarness, {
      props: { client: client(async () => page), workflowId: 'wf-fork' },
    });
    await waitFor(() => expect(container.querySelector('[data-compared-step="1"]')).not.toBeNull());

    await fireEvent.click(getByRole('button', { name: /Step 2/ }));

    expect(
      container.querySelector('[role="group"][aria-label="Input differences, step 2"]')
        ?.textContent,
    ).toContain('[Redacted]');
    expect(getByText('The source has not recorded an output for this step.')).not.toBeNull();
  });

  test('a step only one run has says which run reached it', async () => {
    const page = comparisonPage({
      steps: [
        { index: 1, shared: false, source: side() },
        { index: 2, shared: false, fork: side({ label: 'extra' }) },
      ],
    });
    const { getByRole, getByText, container } = render(ForkComparisonHarness, {
      props: { client: client(async () => page), workflowId: 'wf-fork' },
    });
    await waitFor(() => expect(container.querySelector('[data-compared-step="1"]')).not.toBeNull());
    expect(container.querySelector('[data-compared-step="1"]')?.getAttribute('data-kind')).toBe(
      'source-only',
    );
    expect(container.querySelector('[data-compared-step="2"]')?.getAttribute('data-kind')).toBe(
      'fork-only',
    );

    await fireEvent.click(getByRole('button', { name: /Step 2/ }));
    expect(getByText('The fork has not reached this step.')).not.toBeNull();
    await fireEvent.click(getByRole('button', { name: /Step 3/ }));
    expect(getByText('The source never reached this step.')).not.toBeNull();
  });

  test('shows the server’s refusal, with a retry, instead of an empty comparison', async () => {
    let attempts = 0;
    const { getByText, getByRole } = render(ForkComparisonHarness, {
      props: {
        client: client(async () => {
          attempts += 1;
          if (attempts === 1) throw new HttpClientError(422, 'Workflow wf-fork is not a fork');
          return comparisonPage();
        }),
        workflowId: 'wf-fork',
      },
    });

    await waitFor(() => expect(getByText('Couldn’t load the comparison')).not.toBeNull());
    expect(getByText(/not a fork/)).not.toBeNull();

    await fireEvent.click(getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(getByText('1 step the same as the source')).not.toBeNull());
  });

  test('is the card alone, with no step, until the comparison has been read', async () => {
    const held = Promise.withResolvers<Page>();
    const { container } = render(ForkComparisonHarness, {
      props: { client: client(() => held.promise), workflowId: 'wf-fork' },
    });

    expect(container.querySelector('[data-section="fork-comparison"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-compared-step]')).toHaveLength(0);
    held.resolve(comparisonPage());
    await waitFor(() => expect(container.querySelector('[data-compared-step="1"]')).not.toBeNull());
  });

  test('says there is nothing to compare when the fork has run nothing after the fork point', async () => {
    const { getByRole } = render(ForkComparisonHarness, {
      props: {
        client: client(async () => {
          const page = comparisonPage();
          return { ...page, steps: page.steps.slice(0, 1) };
        }),
        workflowId: 'wf-fork',
      },
    });

    await waitFor(() =>
      expect(getByRole('heading', { name: 'Nothing to compare' })).not.toBeNull(),
    );
  });

  test('draws a step of every kind: changed, the same, only in the source and only in the fork', async () => {
    const { container, getByText } = render(ForkComparisonHarness, {
      props: {
        client: client(async () => ({
          ...comparisonPage(),
          steps: [
            ...comparisonPage().steps,
            { index: 3, shared: false, source: side({ label: 'archive' }) },
            { index: 4, shared: false, fork: side({ label: 'audit' }) },
          ],
        })),
        workflowId: 'wf-fork',
      },
    });

    await waitFor(() => expect(container.querySelector('[data-compared-step="1"]')).not.toBeNull());
    const kinds = [1, 2, 3, 4].map((index) =>
      container.querySelector(`[data-compared-step="${String(index)}"]`)?.getAttribute('data-kind'),
    );
    expect(kinds).toEqual(['changed', 'unchanged', 'source-only', 'fork-only']);
    expect(getByText('Select a step')).not.toBeNull();
  });

  test('offers no Try again for a refusal the server says repeating cannot fix', async () => {
    const restore = installFetchImplementation(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 'weft',
        error: {
          code: -32022,
          message: 'Workflow is not a fork, so there is no source to compare it with.',
          data: { httpStatus: 422, weftCode: 'Unprocessable', retryable: false },
        },
      }),
    );
    try {
      const { getByText, queryByRole } = render(ForkComparisonHarness, {
        props: {
          client: new HttpClient({ baseUrl: 'https://weft.test/api' }),
          workflowId: 'wf-fork',
        },
      });

      await waitFor(() => expect(getByText('Couldn’t load the comparison')).not.toBeNull());
      expect(queryByRole('button', { name: 'Try again' })).toBeNull();
    } finally {
      restore();
    }
  });

  test('draws the steps as the same Cinder list as the panel: the open row is marked, the placeholder leads its pane', async () => {
    const { getByRole, container } = render(ForkComparisonHarness, {
      props: { client: client(async () => comparisonPage()), workflowId: 'wf-fork' },
    });
    await waitFor(() => expect(container.querySelector('[data-compared-step="1"]')).not.toBeNull());

    expect(container.querySelectorAll('.cinder-list-detail')).toHaveLength(1);
    // Each step is one element, a row of Cinder's SelectableRow, for a person and for a spec.
    for (const index of [1, 2]) {
      const rows = container.querySelectorAll(`[data-compared-step="${String(index)}"]`);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.closest('.cinder-selectable-row')).not.toBeNull();
    }
    expect(
      container.querySelector('.cinder-list-detail__detail-body .cinder-empty-state'),
    ).toBeNull();
    expect(container.querySelector('[data-cinder-selected]')).toBeNull();

    await fireEvent.click(getByRole('button', { name: /Step 2, issueTicket/ }));

    expect(
      container
        .querySelector('.cinder-selectable-row[data-cinder-selected] [data-compared-step]')
        ?.getAttribute('data-compared-step'),
    ).toBe('1');
    expect(getByRole('button', { name: /Step 2, issueTicket/ }).getAttribute('aria-current')).toBe(
      'true',
    );
    expect(getByRole('button', { name: /Step 3, notify/ }).getAttribute('aria-current')).toBeNull();
  });
});

describe('fetchForkComparison', () => {
  test('follows nextCursor so a comparison of more than one page is whole', async () => {
    const asked: Array<{ cursor?: string | undefined; limit?: number | undefined }> = [];
    const pages: Record<string, Page> = {
      first: comparisonPage({
        steps: [{ index: 0, shared: true, source: side(), fork: side() }],
        nextCursor: 'step:0',
      }),
      'step:0': comparisonPage({
        steps: [{ index: 1, shared: false, source: side(), fork: side() }],
        nextCursor: 'step:1',
      }),
      'step:1': comparisonPage({
        steps: [{ index: 2, shared: false, source: side() }],
      }),
    };

    const result = await fetchForkComparison(
      client(async (input) => {
        asked.push({ cursor: input.cursor, limit: input.limit });
        return pages[input.cursor ?? 'first']!;
      }),
      'wf-fork',
    );

    expect(result.steps.map((step) => step.index)).toEqual([0, 1, 2]);
    expect(result).not.toHaveProperty('nextCursor');
    expect(asked.map((call) => call.cursor)).toEqual([undefined, 'step:0', 'step:1']);
    expect(new Set(asked.map((call) => call.limit))).toEqual(new Set([1000]));
  });
});

describe('fetchForkPreview', () => {
  test('refuses an answer that is a created fork, not a preview', async () => {
    const operations = {
      'weft.workflows.fork': async () => ({ id: 'wf-created' }),
    };
    const refusal = await rejectionOf(fetchForkPreview({ operations }, 'wf-1', { fromStep: 1 }));
    expect(refusal).toBeInstanceOf(TypeError);
    expect((refusal as TypeError).message).toContain('did not answer the dry run with a preview');
  });

  test('asks for a dry run of the step and revision, and returns the preview', async () => {
    const seen: unknown[] = [];
    const operations = {
      'weft.workflows.fork': async (input: unknown) => {
        seen.push(input);
        return previewAnswer();
      },
    };

    const preview = await fetchForkPreview({ operations }, 'wf-1', {
      fromStep: 4,
      revision: 'rev-x',
    });

    expect(seen).toEqual([{ workflowId: 'wf-1', fromStep: 4, revision: 'rev-x', dryRun: true }]);
    expect(preview.keptSteps).toHaveLength(1);
  });
});

/**
 * The comparison and the dry run reach the server over JSON-RPC, not REST: only one operation has a
 * REST binding in the client, so a call answers HTTP 200 with a fault in its body, and a fault carries
 * its coarse code, never the fine-grained `weftCode` (`WorkflowRevisionUnavailableError`) a REST fault
 * does. A real `HttpClient` over a recording `fetch` pins the transport, and what the dialog frames a
 * refused dry run by.
 */
describe('the requests a real HttpClient sends', () => {
  type Reply = { result: unknown } | { error: { code: number; message: string; data: object } };

  async function recorded(run: (client: HttpClient) => Promise<unknown>, reply: Reply) {
    const requests: { method: string; path: string; body: unknown }[] = [];
    const restore = installFetchImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : (input as Request).url);
      requests.push({
        method: init?.method ?? 'GET',
        path: url.pathname,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Response.json({ jsonrpc: '2.0', id: 'weft', ...reply });
    });
    let failure: unknown;
    try {
      await run(new HttpClient({ baseUrl: 'https://weft.test/api' }));
    } catch (error) {
      failure = error;
    } finally {
      restore();
    }
    return { requests, failure };
  }

  test('weft.workflows.compare is a JSON-RPC call for the fork, with the page size', async () => {
    const { requests, failure } = await recorded(
      (client) => fetchForkComparison(client, 'wf-fork'),
      {
        result: { workflowId: 'wf-fork', sourceWorkflowId: 'wf-1', forkPoint: 2, steps: [] },
      },
    );
    expect(failure).toBeUndefined();
    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/api/jsonrpc',
        body: {
          jsonrpc: '2.0',
          method: 'weft.workflows.compare',
          params: { workflowId: 'wf-fork', limit: 1000 },
          id: 'weft.workflows.compare',
        },
      },
    ]);
  });

  test('weft.workflows.fork with dryRun is a JSON-RPC call with the step, revision and dryRun', async () => {
    const { requests, failure } = await recorded(
      (client) => fetchForkPreview(client, 'wf-1', { fromStep: 4, revision: 'rev-x' }),
      { result: previewAnswer() },
    );
    expect(failure).toBeUndefined();
    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/api/jsonrpc',
        body: {
          jsonrpc: '2.0',
          method: 'weft.workflows.fork',
          params: { workflowId: 'wf-1', fromStep: 4, revision: 'rev-x', dryRun: true },
          id: 'weft.workflows.fork',
        },
      },
    ]);
  });

  test('a dry run the server refuses for an uninstalled revision is framed as a revision conflict, without a fine-grained weftCode', async () => {
    const { failure } = await recorded(
      (client) => fetchForkPreview(client, 'wf-1', { fromStep: 1, revision: 'rev-missing' }),
      {
        error: {
          code: -32009,
          message: 'Revision rev-missing is not registered',
          // What the server writes for a `WorkflowRevisionUnavailableError`: the fault's own `reason`,
          // and the envelope's coarse `weftCode` over the fine-grained one.
          data: { reason: 'not-registered', weftCode: 'Conflict', httpStatus: 409 },
        },
      },
    );
    expect(failure).toBeInstanceOf(HttpClientError);
    expect((failure as HttpClientError).weftCode).toBeUndefined();
    expect(isForkRevisionConflict(failure)).toBe(true);
  });

  test('another conflict of a fork is not framed as a revision conflict', async () => {
    const { failure } = await recorded(
      (client) => fetchForkPreview(client, 'wf-1', { fromStep: 1 }),
      {
        error: {
          code: -32009,
          message: 'The source run was replaced while the fork resolved',
          data: {
            reason: 'The source run was replaced while the fork resolved',
            weftCode: 'Conflict',
            httpStatus: 409,
          },
        },
      },
    );
    expect(failure).toBeInstanceOf(HttpClientError);
    expect(isForkRevisionConflict(failure)).toBe(false);
  });
});
