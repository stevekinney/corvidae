/**
 * `/reviews`: one inbox of everything waiting on the person, the longest waiting first, with the
 * open review beside the list and a Done tab of what was decided, over a Bureau that answers from a
 * table (`bureau-world.test-support.ts`). The keys that act on the open review are checked through
 * the registry, as the shell reads them (`lib/shortcuts.ts`).
 */
import { quietFor } from '@lostgradient/testing/wait-until';
import { HttpClient, type PendingReviewEntry, type ReviewListEntry } from '@lostgradient/weft';
import type { QueryClient } from '@tanstack/svelte-query';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { tick } from 'svelte';

import { invalidateForBureauEvent } from '~/src/application/bureau-event-queries.ts';
import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
import { humanWaitFixture, toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import type { BureauToolApproval } from '~/src/lib/bureau-reviews.ts';
import { StubFault, type BureauHandler } from '~/src/lib/bureau-stub.test-support.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { BUREAU_RESYNC_KIND } from '~/src/lib/live-source/bureau-event-frame.ts';
import { router } from '~/src/lib/router.svelte.ts';
import {
  AUTHORIZATION_SCOPES,
  type AuthorizationScope,
  type PrincipalStore,
} from '~/src/lib/scopes.svelte.ts';
import { shortcuts } from '~/src/lib/shortcuts.ts';
import { waitingReviewsQueryKey } from './reviews-data.ts';
import Harness from './reviews-shell.test-harness.svelte';

let stub: BureauWorldStub | undefined;

beforeEach(() => {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
});

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
});

export function weftPending(overrides: Partial<PendingReviewEntry> = {}): PendingReviewEntry {
  return {
    status: 'pending',
    reviewId: 'weft-review-1',
    workflowId: 'wf_4a9f8c31e7b2d05a6f912c10',
    artifact: {},
    reviewType: 'Contract approval',
    reviewers: ['ops@example.com'],
    allowPartial: false,
    createdAt: Date.now() - 60_000,
    timeout: 3_600_000,
    ...overrides,
  };
}

function open(
  world: Partial<BureauWorld> = {},
  scopes: readonly AuthorizationScope[] = AUTHORIZATION_SCOPES,
  address = '/reviews',
  onQueryClient?: (client: QueryClient) => void,
) {
  stub = installBureauWorld(emptyBureauWorld(world));
  router.navigate(address, { replace: true });
  return render(Harness, {
    props: { client: new HttpClient({ baseUrl: 'http://localhost/api' }), scopes, onQueryClient },
  } as never);
}

const APPROVAL = toolApprovalFixture({ requestedAt: Date.now() - 120_000 });
const QUESTION = humanWaitFixture({ sessionId: 'session-2', requestedAt: Date.now() - 90_000 });

function rows(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-review-row]')];
}

async function approveRefund(
  findByRole: (role: string, options: { name: string }) => Promise<HTMLElement>,
): Promise<void> {
  await fireEvent.click(await findByRole('button', { name: 'Approve' }));
  await fireEvent.click(await findByRole('button', { name: 'Press again to approve' }));
}

/** Opens the row at `index`, as a click on it does. */
async function openRow(container: HTMLElement, index: number): Promise<void> {
  const row = rows(container)[index];
  const primary = row?.querySelector<HTMLElement>('.cinder-selectable-row__primary') ?? row;
  if (primary === undefined) throw new Error(`There is no row ${String(index)}.`);
  await fireEvent.click(primary);
}

/** The key press the shell would hand the registry on `/reviews`, with focus where `editable` says. */
function press(key: string, editable = false): boolean {
  return shortcuts.handleKey(
    { key, metaKey: false, ctrlKey: false, altKey: false, editable },
    { routePattern: '/reviews', regions: ['list-detail'] },
    Date.now(),
  );
}

const RESPONDED = {
  taskId: QUESTION.runId,
  messageId: 'm',
  reviewId: QUESTION.id,
  kind: 'human-wait',
  decision: 'approve',
  receipt: 'applied',
};

describe('the reviews page', () => {
  test('opens an approval without a render fault', async () => {
    const { container, queryByRole } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    const fault = queryByRole('button', { name: 'Svelte error' });
    if (fault) {
      await fireEvent.click(fault);
      throw new Error(container.querySelector('pre')?.textContent ?? 'Svelte render fault');
    }
    expect(queryByRole('button', { name: 'Approve' })).not.toBeNull();
  });
  test('shows the authorized refund summary and distinguishes an approved decision from a settled refund', async () => {
    const review = toolApprovalFixture({
      effect: {
        kind: 'refund',
        refundId: 'refund-1',
        orderId: 'order-1001',
        cents: 4200,
        currency: 'USD',
        status: 'provider-pending',
      },
    });
    const { container, findByText } = open({ reviews: [review] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByText(/\$42\.00.*order order-1001.*Refund pending/);
    expect(container.textContent).not.toContain('Refunded');
  });
  for (const [place, words] of [
    [{ insideFolder: true }, 'It wants to change 2 files in /work'],
    [{}, 'It wants to change 2 files, possibly outside /work'],
    [{ cwd: '/work\u{202e}' }, 'possibly outside /work⟨U+202E⟩'],
    [{ grantRoot: '/srv' }, 'It also asks to write to /srv.'],
    // Below the reason and the folder.
    [
      { hostFolder: true, reason: 'To tidy up.' },
      'To tidy up. It wants to change 2 files, possibly outside /work Changes things This can change Interborough’s own files, so you’re asked every time.',
    ],
    [
      { hostFolder: 'unknown' },
      'Interborough can’t tell whether this changes its own files, so you’re asked every time.',
    ],
  ] as const) {
    test(`says of Codex's files: ${words}`, async () => {
      const changes = ['a.md', 'b.md'].map((path) => ({ path, diff: '@@ -1 +1 @@\n-a\n+b' }));
      const child = {
        childRunId: 'worker',
        protocol: 'codex',
        action: 'file-change',
        cwd: '/work',
        fileCount: 2,
        changes,
        ...place,
      } as const;
      const { container } = open({ reviews: [humanWaitFixture({ child })] });
      await waitFor(() => expect(rows(container).length).toBe(1));
      await openRow(container, 0);
      await waitFor(() => expect(container.textContent?.replaceAll(/\s+/g, ' ')).toContain(words));
    });
  }
  test('says Refunded only when the provider reports a successful refund', async () => {
    const review = toolApprovalFixture({
      effect: {
        kind: 'refund',
        refundId: 'refund-1',
        orderId: 'order-1001',
        cents: 4200,
        currency: 'USD',
        status: 'succeeded',
      },
    });
    const { container, findByText } = open({ reviews: [review] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByText(/\$42\.00.*order order-1001.*Refunded/);
  });
  test('does not send or display a late decision after the actor changes', async () => {
    stub = installBureauWorld(emptyBureauWorld({ reviews: [APPROVAL] }));
    let principal!: PrincipalStore;
    let finishRead!: (value: unknown) => void;
    stub.on(
      'bureau.reviews.get',
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        }),
    );
    router.navigate('/reviews', { replace: true });
    const { container, findByRole } = render(Harness, {
      props: {
        client: new HttpClient({ baseUrl: 'http://localhost/api' }),
        scopes: AUTHORIZATION_SCOPES,
        onPrincipal: (store: PrincipalStore) => {
          principal = store;
        },
      },
    } as never);
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await approveRefund(findByRole);
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.get').length).toBe(1));
    stub.on('bureau.reviews.list', () => ({ reviews: [], nextPageToken: null, total: 0 }));
    principal.setPrincipal({
      workspace: { workspaceId: 'workspace-a', actorId: 'actor-b' },
      scopes: AUTHORIZATION_SCOPES,
      subject: 'other',
      unauthenticatedAccess: null,
    });
    finishRead(APPROVAL);
    await waitFor(() => expect(rows(container)).toHaveLength(0));
    expect(stub.callsTo('bureau.reviews.resolve')).toHaveLength(0);
  });
  test('loads every waiting page and keeps the navigation count in sync', async () => {
    const reviews = Array.from({ length: 101 }, (_, index) =>
      toolApprovalFixture({
        id: `approval:${index}`,
        runId: `run:${index}`,
        sessionId: `session:${index}`,
      }),
    );
    let queryClient: QueryClient | undefined;
    const { container } = open({ reviews }, AUTHORIZATION_SCOPES, '/reviews', (client) => {
      queryClient = client;
    });
    await waitFor(() => expect(rows(container)).toHaveLength(101));
    expect(container.textContent).toContain('101');
    expect(
      stub?.callsTo('bureau.reviews.list').some((call) => call.params['pageToken'] === '100'),
    ).toBe(true);
    expect(
      queryClient?.getQueryData(
        waitingReviewsQueryKey({
          workspace: { workspaceId: 'workspace-a', actorId: 'actor-a' },
          scopes: AUTHORIZATION_SCOPES,
          subject: 'tester',
          unauthenticatedAccess: null,
        }),
      ),
    ).toHaveLength(101);
  });
  test('draws its heading, the J and K hint and placeholder rows while its list is read (row 26a)', async () => {
    stub = installBureauWorld(emptyBureauWorld());
    // The list is still being read: the Bureau has not answered.
    stub.on('bureau.reviews.list', () => new Promise(() => {}));
    router.navigate('/reviews', { replace: true });
    const { container } = render(Harness, {
      props: {
        client: new HttpClient({ baseUrl: 'http://localhost/api' }),
        scopes: AUTHORIZATION_SCOPES,
      },
    } as never);

    await waitFor(() => expect(container.querySelector('h1')?.textContent).toBe('Reviews'));
    expect(container.textContent).toContain(REVIEWS_COPY.keysHint);
    await waitFor(() =>
      expect(container.querySelector('.cinder-list-detail__rows[aria-busy="true"]')).not.toBeNull(),
    );
    expect(rows(container)).toHaveLength(0);
  });

  test('keeps an irreversible approval consequence after its two core lines (rows 07c, 07f)', async () => {
    const { container } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    const risk = container.querySelector('[data-testid="review-row-risk"]');

    expect(risk?.textContent).toBe(REVIEWS_COPY.cantBeUndone);
    // The separate meta line cannot be cut short with the agent or timestamp.
    expect(risk?.closest('.cinder-selectable-row__meta')).not.toBeNull();
    expect(risk?.closest('.ib-review-row__kind')).toBeNull();
  });

  test('lists the Bureau’s reviews and the engine’s in one list, the longest waiting first', async () => {
    const { container, getByRole } = open({
      reviews: [QUESTION, APPROVAL],
      weftReviews: [weftPending()],
    });
    await waitFor(() => expect(rows(container).length).toBe(3));
    expect(container.querySelector('h1')?.textContent).toBe('Reviews');
    expect(rows(container)[0]?.textContent).toContain('Refund order-1001?');
    expect(rows(container)[1]?.textContent).toContain(
      'Which environment should the release go to?',
    );
    expect(rows(container)[2]?.textContent).toContain('Contract approval');
    // One count, on the segment, and no section of its own for the engine's reviews.
    expect(getByRole('radio', { name: /^Waiting\s*,\s*3$/ })).not.toBeNull();
    expect(container.textContent).not.toContain('Workflow reviews');
    expect(container.textContent).not.toContain('Engine');
  });

  describe('with reviews that remote agents asked for', () => {
    const remote = toolApprovalFixture({
      id: 'approval:remote:1',
      sessionId: 'session-remote',
      requestedAt: APPROVAL.requestedAt - 600_000,
      caller: {},
    });
    const bands = (container: HTMLElement) =>
      [...container.querySelectorAll('.cinder-data-list-group')].map((group) => [
        group.querySelector('.cinder-data-list-group__label')?.textContent?.trim(),
        [...group.querySelectorAll('[data-review-row]')].map((row) =>
          row.getAttribute('data-review-row'),
        ),
      ]);

    test('lists the others first, then those, and J follows that order', async () => {
      const { container } = open({ reviews: [remote, APPROVAL, QUESTION] });
      await waitFor(() => expect(rows(container).length).toBe(3));
      expect(bands(container)).toEqual([
        ['From your work', [`bureau:${APPROVAL.id}`, `bureau:${QUESTION.id}`]],
        ['From remote agents and API keys', [`bureau:${remote.id}`]],
      ]);
      const reached = new Set<string | null | undefined>();
      rows(container)[0]!.focus();
      for (let press = 0; press < 3; press += 1) {
        await fireEvent.keyDown(document.activeElement!, { key: 'j' });
        await tick();
        reached.add(document.activeElement?.getAttribute('data-review-row'));
      }
      expect([...reached].slice(-2)).toEqual([`bureau:${QUESTION.id}`, `bureau:${remote.id}`]);
    });

    test('lists a chat with text from a key in the same band', async () => {
      const chat = { ...remote, id: 'approval:chat:1', caller: { chat: true } } as const;
      const { container } = open({ reviews: [remote, chat, APPROVAL] });
      await waitFor(() => expect(rows(container).length).toBe(3));
      const listed = bands(container);
      expect(listed.map(([label]) => label)).toEqual([
        'From your work',
        'From remote agents and API keys',
      ]);
      expect(new Set(listed[1]?.[1])).toEqual(
        new Set([`bureau:${remote.id}`, 'bureau:approval:chat:1']),
      );
    });

    test('draws no heading over one kind alone', async () => {
      const { container } = open({ reviews: [remote] });
      await waitFor(() => expect(rows(container).length).toBe(1));
      expect(bands(container)).toEqual([]);
      expect(rows(container)[0]?.textContent).toContain('For a remote agent');
      cleanup();
      stub?.restore();
      const own = open({ reviews: [APPROVAL, QUESTION] });
      await waitFor(() => expect(rows(own.container).length).toBe(2));
      expect(bands(own.container)).toEqual([]);
      expect(own.container.textContent).not.toContain('remote agent');
    });

    test('says so under Done too', async () => {
      const resolution = { decision: 'approve', decidedBy: 'steve', decidedAt: Date.now() - 1_000 };
      const { container } = open(
        { reviews: [{ ...remote, status: 'approved', resolution } as BureauToolApproval] },
        AUTHORIZATION_SCOPES,
        '/reviews?tab=done',
      );
      await waitFor(() => expect(rows(container).length).toBe(1));
      expect(rows(container)[0]?.textContent).toContain('For a remote agent');
    });
  });

  test('says nothing is waiting with the done kind of empty state', async () => {
    const { findByText, container } = open({});
    await findByText(REVIEWS_COPY.allCaughtUp);
    expect(container.querySelector('[data-kind="done"], .cinder-empty-state')).not.toBeNull();
    expect(container.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
    expect(container.textContent).not.toContain(REVIEWS_COPY.pastDecisions);
  });

  test('recovers the ordinary Done list from an empty Waiting inbox with past decisions', async () => {
    const pastDecision = toolApprovalFixture({
      status: 'approved',
      resolution: { decision: 'approve', decidedBy: 'steve', decidedAt: Date.now() - 60_000 },
    });
    const { findByRole, container } = open({ reviews: [pastDecision] });
    const link = await findByRole('link', { name: REVIEWS_COPY.pastDecisions });

    expect(link.getAttribute('href')).toBe('/reviews?tab=done');
    await fireEvent.click(link);
    await waitFor(() => expect(router.search.get('tab')).toBe('done'));
    await waitFor(() => expect(rows(container).length).toBe(1));
    expect(rows(container)[0]?.textContent).toContain('Approved');
  });

  test('opens a review from its row, and keeps it in the address', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL, QUESTION] });
    await waitFor(() => expect(rows(container).length).toBe(2));
    await openRow(container, 0);
    await findByRole('button', { name: 'Approve' });
    expect(router.search.get('review')).toBe(`bureau:${APPROVAL.id}`);
  });

  test('opens the review the address names', async () => {
    const { findByRole } = open(
      { reviews: [APPROVAL, QUESTION] },
      AUTHORIZATION_SCOPES,
      `/reviews?review=${encodeURIComponent(`bureau:${APPROVAL.id}`)}`,
    );
    await findByRole('button', { name: 'Approve' });
  });

  test('gives each part of the source line a link: the agent, the chat and the run', async () => {
    const { container, findByTestId } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    const source = await findByTestId('review-source');
    expect(source.textContent).toContain('Asked by');
    // How long it has waited, as a duration (rows 25f, 26o).
    expect(source.textContent?.replace(/\s+/g, ' ')).toMatch(/waiting \d+ (min|h|days?)/);
    expect(source.textContent).not.toContain('ago');
    const hrefs = [...source.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual(['/agents/tool-runner', '/chats/session-1', '/runs/run-1']);
  });

  test('asks the merged list for what is waiting, which holds the engine’s reviews too', async () => {
    const { container } = open({ reviews: [APPROVAL], weftReviews: [weftPending()] });
    await waitFor(() => expect(rows(container).length).toBe(2));
    expect(
      stub?.callsTo('bureau.reviews.list').some((call) => call.params['status'] === 'pending'),
    ).toBe(true);
  });
});

describe('deciding a Bureau tool approval', () => {
  test('renders approval details through Chat’s public shared approval row (COR-2426)', async () => {
    const source = await Bun.file(new URL('./approval-pane.svelte', import.meta.url)).text();

    expect(source).toContain("from '@lostgradient/chat'");
    expect(source).toContain('<ToolApprovalPart');
    expect(source).not.toContain('<ApprovalCard');
  });

  test('shared approval detail maps all fields and raw JSON', async () => {
    const approval = toolApprovalFixture({
      approval: {
        ...APPROVAL.approval,
        toolName: 'issue-refund',
        arguments: { orderId: '4471', amount: '$42.00', reason: 'Arrived damaged' },
        action: {
          type: 'approval',
          risk: 'high',
          irreversible: true,
          operation: { kind: 'other' },
          message: 'Refund order 4471 for $42.00?',
          consequence: 'Sends $42.00 back to the original card.',
        },
      },
    });
    const { container, findByRole, findByText } = open({ reviews: [approval] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);

    expect(container.querySelector('[data-cinder-layout="detail"]')).not.toBeNull();
    expect(await findByRole('heading', { name: 'Refund order 4471 for $42.00?' })).not.toBeNull();
    expect(await findByText('Order ID')).not.toBeNull();
    expect(await findByText('Amount')).not.toBeNull();
    expect(await findByText('Reason')).not.toBeNull();
    expect(container.querySelector('.cinder-approval-card__detail-risk')?.textContent?.trim()).toBe(
      'Can’t be undone. Sends $42.00 back to the original card.',
    );
    const input = await findByRole('group', { name: 'Input' });
    const consequence = container.querySelector('.cinder-approval-card__consequence');
    if (!(consequence instanceof HTMLElement)) throw new Error('Missing declared tool consequence');
    expect(consequence?.textContent).toBe('Sends $42.00 back to the original card.');
    expect(input.compareDocumentPosition(consequence) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );
    await fireEvent.click(await findByRole('radio', { name: 'JSON' }));
    const json = container.querySelector('.cinder-json-viewer')?.textContent?.replace(/\s+/g, '');
    expect(json).toContain('{orderId:"4471"amount:"$42.00"reason:"Arriveddamaged"}');
    expect(consequence?.textContent).toBe('Sends $42.00 back to the original card.');
  });

  test('checking remember alone sends no decision', async () => {
    const { container, getByLabelText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);

    await fireEvent.click(getByLabelText(/allow .* for the rest of this chat/i));

    expect(stub?.callsTo('bureau.reviews.resolve')).toEqual([]);
  });

  test('shows the tool and what it was given before it is decided', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByRole('button', { name: 'Approve' });
    // What it was given, on one line with each name in words (row 26o, COR-2426), the names muted
    // apart from the values (design review 1).
    const input = container.querySelector('.cinder-payload-inspector');
    expect(input?.textContent).toContain('Order ID');
    expect(input?.textContent).toContain('order-1001');
    expect(input?.textContent).toContain('Cents');
    expect(input?.textContent).toContain('4200');
  });

  test('approves through bureau.reviews.resolve with the review’s id and round, and the row goes', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await approveRefund(findByRole);
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toEqual({
      id: APPROVAL.id,
      decision: 'approve',
      round: APPROVAL.round,
      decisionSurface: 'reviews',
    });
    await waitFor(() => expect(rows(container).length).toBe(0));
  });

  test('allows the tool for the rest of the chat by sending remember with the approval', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await fireEvent.click(
      await findByRole('checkbox', { name: /allow .* for the rest of this chat/i }),
    );
    await approveRefund(findByRole);
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toEqual({
      id: APPROVAL.id,
      decision: 'approve',
      round: APPROVAL.round,
      decisionSurface: 'reviews',
      remember: true,
    });
  });

  test('sends the note typed before Approve as the reason, trimmed', async () => {
    const { container, findByRole, getByLabelText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await fireEvent.input(getByLabelText('Note (optional)'), {
      target: { value: '  Go ahead, but only this once.  ' },
    });
    await approveRefund(findByRole);
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toEqual({
      id: APPROVAL.id,
      decision: 'approve',
      reason: 'Go ahead, but only this once.',
      round: APPROVAL.round,
      decisionSurface: 'reviews',
    });
  });

  test('sends the note typed before an approved remembered decision as the reason', async () => {
    const { container, findByRole, getByLabelText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await fireEvent.input(getByLabelText('Note (optional)'), {
      target: { value: 'Fine for this chat.' },
    });
    await fireEvent.click(
      await findByRole('checkbox', { name: /allow .* for the rest of this chat/i }),
    );
    await approveRefund(findByRole);
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toEqual({
      id: APPROVAL.id,
      decision: 'approve',
      reason: 'Fine for this chat.',
      round: APPROVAL.round,
      decisionSurface: 'reviews',
      remember: true,
    });
  });

  test('says what the note is for, under the field', async () => {
    const { container, findByText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByText(REVIEWS_COPY.noteDescription);
  });

  test('labels the optional note with Cinder marker text', async () => {
    const { container, findByLabelText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    expect(await findByLabelText('Note (optional)')).not.toBeNull();
    expect(container.textContent).toContain('Note (optional)');
  });

  test('says the approval was not remembered when the Bureau could not store the grant', async () => {
    const { container, findByRole, findByText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.reviews.resolve', () => ({
      id: APPROVAL.id,
      kind: 'tool-approval',
      decision: 'approve',
      receipt: 'applied',
      remembered: false,
    }));
    await fireEvent.click(
      await findByRole('checkbox', { name: /allow .* for the rest of this chat/i }),
    );
    await approveRefund(findByRole);
    await findByText(REVIEWS_COPY.notRemembered.title);
  });

  test('denies with a note as a rejection carrying the note, and without one as a plain denial', async () => {
    const { container, findByRole, getByLabelText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await fireEvent.input(getByLabelText('Note (optional)'), {
      target: { value: 'Wrong order.' },
    });
    await fireEvent.click(await findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toEqual({
      id: APPROVAL.id,
      decision: 'reject',
      reason: 'Wrong order.',
      round: APPROVAL.round,
      decisionSurface: 'reviews',
    });
  });

  test('sends a plain denial when no note was typed', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await fireEvent.click(await findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toMatchObject({ decision: 'deny' });
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).not.toHaveProperty('reason');
  });

  test('shows Denying while the matching denial is held in flight', async () => {
    const { container, findByRole, getByRole, queryByRole } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    let release: () => void = () => {};
    stub?.on(
      'bureau.reviews.resolve',
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    await fireEvent.click(await findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve')).toHaveLength(1));
    try {
      await waitFor(() => expect(getByRole('button', { name: 'Denying…' })).not.toBeNull());
      expect(queryByRole('button', { name: 'Approving…' })).toBeNull();
    } finally {
      release();
    }
  });

  test('opens the review after the one decided', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL, QUESTION] });
    await waitFor(() => expect(rows(container).length).toBe(2));
    await openRow(container, 0);
    await approveRefund(findByRole);
    await waitFor(() => expect(rows(container).length).toBe(1));
    await findByRole('textbox', { name: /your answer/i });
    expect(router.search.get('review')).toBe(`bureau:${QUESTION.id}`);
  });

  test('refetches the list the moment a decision is made', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL, QUESTION] });
    await waitFor(() => expect(rows(container).length).toBe(2));
    await openRow(container, 0);
    const before = stub?.callsTo('bureau.reviews.list').length ?? 0;
    await fireEvent.click(await findByRole('button', { name: 'Deny' }));
    await waitFor(() =>
      expect(stub?.callsTo('bureau.reviews.list').length).toBeGreaterThan(before),
    );
  });

  test('names an approval failure and keeps the pending review when the durable outcome is unknown', async () => {
    const { container, findByRole, findByText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.reviews.resolve', () => {
      throw new Error('The Bureau broke.');
    });
    await approveRefund(findByRole);
    await findByText(new RegExp(REVIEWS_COPY.approvalFailed.approve));
    expect(rows(container).length).toBe(1);
    expect(container.textContent).not.toMatch(/Nothing (?:was refunded|changed)/);
  });

  test.each(['Approve', 'Deny'] as const)(
    'shows the returned %s failure while retaining the review',
    async (decision) => {
      const { container, findByRole, findByText } = open({ reviews: [APPROVAL] });
      await waitFor(() => expect(rows(container).length).toBe(1));
      await openRow(container, 0);
      stub?.on('bureau.reviews.resolve', () => {
        throw new StubFault('Internal', 500, 'The reviewer could not reach the agent.');
      });
      if (decision === 'Approve') await approveRefund(findByRole);
      else await fireEvent.click(await findByRole('button', { name: 'Deny' }));
      await findByText('The reviewer could not reach the agent.');
      expect(rows(container).length).toBe(1);
    },
  );
});

describe('the keys that act on the open review', () => {
  test('A approves the open approval, and D denies it with the note typed', async () => {
    const { container, getByLabelText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    // With nothing open, the keys act on nothing.
    expect(press('a')).toBe(true);
    expect(stub?.callsTo('bureau.reviews.resolve')).toEqual([]);

    await openRow(container, 0);
    await waitFor(() => expect(getByLabelText('Note (optional)')).not.toBeNull());
    await fireEvent.input(getByLabelText('Note (optional)'), {
      target: { value: 'Not today.' },
    });
    press('d');
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toEqual({
      id: APPROVAL.id,
      decision: 'reject',
      reason: 'Not today.',
      round: APPROVAL.round,
      decisionSurface: 'reviews',
    });
  });

  test('A sends an approval', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByRole('button', { name: 'Approve' });
    press('a');
    await findByRole('button', { name: 'Press again to approve' });
    expect(stub?.callsTo('bureau.reviews.resolve')).toEqual([]);
    press('a');
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toMatchObject({
      id: APPROVAL.id,
      decision: 'approve',
    });
  });

  test('A approves a reversible request in one press', async () => {
    const reversibleApproval = toolApprovalFixture({
      approval: {
        ...APPROVAL.approval,
        action: {
          type: 'approval',
          message: 'Look up this order?',
          operation: { kind: 'other' },
          risk: 'medium',
        },
      },
    });
    const { container, findByRole, queryByText } = open({ reviews: [reversibleApproval] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByRole('heading', { name: 'Look up this order?' });
    expect(queryByText("Can't be undone.")).toBeNull();
    press('a');
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toMatchObject({
      id: reversibleApproval.id,
      decision: 'approve',
    });
  });

  test('do nothing while a field is being typed in', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByRole('button', { name: 'Approve' });
    expect(press('a', true)).toBe(false);
    expect(press('d', true)).toBe(false);
    expect(stub?.callsTo('bureau.reviews.resolve')).toEqual([]);
  });

  test('do not act on a question, which is answered rather than approved', async () => {
    const { container, findByRole } = open({ reviews: [QUESTION] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByRole('textbox', { name: /your answer/i });
    press('a');
    press('d');
    expect(stub?.callsTo('bureau.reviews.resolve')).toEqual([]);
    expect(stub?.callsTo('bureau.tasks.respond')).toEqual([]);
  });

  test('are listed in the shortcut map under Reviews, and gone when the page is', async () => {
    const { container, unmount } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    const labels = () =>
      shortcuts
        .groups()
        .find((group) => group.label === REVIEWS_COPY.shortcutGroup)
        ?.shortcuts.map((shortcut) => shortcut.action);
    expect(labels()).toContain(REVIEWS_COPY.approveShortcut);
    expect(labels()).toContain(REVIEWS_COPY.denyShortcut);
    expect(labels()).toContain(REVIEWS_COPY.pickShortcut(9));
    unmount();
    expect(labels()).toBeUndefined();
  });
});

describe('one list failing', () => {
  /** Opens `/reviews` over a Bureau whose list fails from the first request, the frame's probe included. */
  function openFailing(fault: StubFault, world: Partial<BureauWorld>) {
    stub = installBureauWorld(emptyBureauWorld(world));
    stub.on('bureau.reviews.list', () => {
      throw fault;
    });
    router.navigate('/reviews', { replace: true });
    return render(Harness, {
      props: {
        client: new HttpClient({ baseUrl: 'http://localhost/api' }),
        scopes: AUTHORIZATION_SCOPES,
      },
    } as never);
  }

  test('says so with a banner and Try again, on a page that is up', async () => {
    const { container, findByRole, findByText } = openFailing(
      new StubFault('EngineFailure', 500, 'The Bureau broke.'),
      {},
    );
    // The stub says "Bureau"; the page reads "the server".
    await findByText('The server broke.');
    await waitFor(() =>
      expect(container.querySelector('[data-view="reviews"]')?.getAttribute('data-state')).toBe(
        'ready',
      ),
    );
    expect(container.textContent).not.toContain(REVIEWS_COPY.allCaughtUp);

    stub?.on('bureau.reviews.list', () => ({ reviews: [], nextPageToken: null, total: 0 }));
    await fireEvent.click(await findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(container.textContent).not.toContain('The server broke.'));
  });

  test('still refuses the whole page when the Bureau refuses the caller', async () => {
    const { container, findByRole } = openFailing(new StubFault('Forbidden', 403, 'No.'), {
      weftReviews: [weftPending()],
    });
    await findByRole('heading', { level: 1, name: 'Your sign-in can’t open Reviews' });
    expect(container.querySelector('[data-view="reviews"]')?.getAttribute('data-state')).toBe(
      'forbidden',
    );
  });
});

describe('the approval’s details', () => {
  type ToolOperation = Extract<
    BureauToolApproval['approval']['action'],
    { type: 'approval' }
  >['operation'];

  const operation = (toolOperation: ToolOperation) =>
    toolApprovalFixture({
      requestedAt: Date.now() - 120_000,
      approval: {
        ...toolApprovalFixture().approval,
        action: {
          type: 'approval',
          message: 'Run it?',
          risk: 'high',
          operation: toolOperation,
        },
      },
    });

  test('shows what the approval would run: the command and the files, without a click', async () => {
    const approval = operation({
      kind: 'command',
      command: 'bun run deploy',
      filesTouched: ['dist/app.js'],
    });
    const { container, findByText } = open({ reviews: [approval] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByText('bun run deploy');
    expect(container.textContent).toContain('dist/app.js');
    expect(container.textContent).toContain('It wants to run Issue refund');
  });

  test('keeps a non-unified patch readable and collapses its repeated path', async () => {
    const approval = operation({
      kind: 'patch',
      diff: 'Replace the installed file with the generated output.',
      filesTouched: ['dist/app.js', 'dist/app.js'],
    });
    const { container, findByText } = open({ reviews: [approval] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByText('Replace the installed file with the generated output.');
    expect(container.textContent).not.toContain('Something went wrong');
    const paths = container.querySelectorAll('.cinder-approval-card__file-path');
    expect([...paths].map((path) => path.textContent)).toEqual(['dist/app.js']);
  });

  test('shows the beginning of a long unified patch and lets the operator open the rest', async () => {
    const lines = Array.from({ length: 1500 }, (_, index) => `+line-${index + 1}`);
    const diff = [
      'diff --git a/dist/app.js b/dist/app.js',
      '--- a/dist/app.js',
      '+++ b/dist/app.js',
      '@@ -0,0 +1,1500 @@',
      ...lines,
    ].join('\n');
    const approval = operation({ kind: 'patch', diff, filesTouched: ['dist/app.js'] });
    const { container, findByRole, getByRole } = open({ reviews: [approval] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);

    await findByRole('heading', { name: 'Run it?' });
    const viewer = getByRole('region', { name: 'Changes' });
    expect(viewer.textContent).toContain('Showing 1000 of 1500 lines');
    expect(viewer.textContent).toContain('line-1000');
    expect(viewer.textContent).not.toContain('line-1500');

    await fireEvent.click(getByRole('button', { name: 'Show the whole diff' }));
    await waitFor(() => expect(viewer.textContent).toContain('line-1500'));
  });
});

describe('a review event', () => {
  /** Opens `address` over `world` with both feeds live, so only an event or a person asks again. */
  function openLive(address: string, world: BureauWorld, list?: BureauHandler) {
    stub = installBureauWorld(world);
    if (list !== undefined) stub.on('bureau.reviews.list', list);
    router.navigate(address, { replace: true });
    const clients: QueryClient[] = [];
    const { container, findByRole } = render(Harness, {
      props: {
        client: new HttpClient({ baseUrl: 'http://localhost/api' }),
        scopes: AUTHORIZATION_SCOPES,
        onQueryClient: (client: QueryClient) => clients.push(client),
        live: true,
      },
    } as never);
    const queryClient = clients[0]!;
    /** Waits for the page to be quiet, and returns how many times the lists have been asked for. */
    const quietReads = async (): Promise<number> => {
      await quietFor(50);
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      return stub!.callsTo('bureau.reviews.list').length;
    };
    const send = (kind: string) => invalidateForBureauEvent(queryClient, { kind });
    return { container, findByRole, queryClient, quietReads, send };
  }

  const pageOf = (reviews: readonly unknown[]) => ({
    reviews,
    nextPageToken: null,
    total: reviews.length,
  });

  test('shows the first review of an empty inbox after an event that changed nothing', async () => {
    const world = emptyBureauWorld();
    const { container, quietReads, send } = openLive('/reviews', world);
    const arrival = await quietReads();

    // The feed's catch-up asks the lists again, and the Bureau answers with what is already shown.
    send(BUREAU_RESYNC_KIND);
    expect(await quietReads()).toBe(arrival + 2);

    world.reviews = [APPROVAL];
    send('review.requested');
    await quietReads();
    expect(rows(container)).toHaveLength(1);
  });

  test('is heard after the lists failed to load on the page before and on this one', async () => {
    let failing = true;
    const { container, findByRole, quietReads, send } = openLive(
      '/checks',
      emptyBureauWorld(),
      (params) => {
        if (failing) throw new StubFault('EngineFailure', 500, 'The Bureau broke.');
        return pageOf(params['status'] === 'pending' ? [APPROVAL] : []);
      },
    );
    expect(await quietReads()).toBeGreaterThan(0);
    router.navigate('/reviews');
    await findByRole('button', { name: 'Try again' });

    // Each event asks each list once, however the Bureau answers: a failure never asks again.
    const arrival = await quietReads();
    send('review.requested');
    expect(await quietReads()).toBe(arrival + 2);
    expect(container.textContent).toContain('The server broke.');

    failing = false;
    send('review.requested');
    expect(await quietReads()).toBe(arrival + 4);
    expect(rows(container)).toHaveLength(1);
    expect(container.textContent).not.toContain('The server broke.');
  });

  test('is heard after a read the page before left behind fails', async () => {
    const leftBehind = Promise.withResolvers<never>();
    let waiting: readonly unknown[] = [];
    const { container, queryClient, quietReads, send } = openLive(
      '/checks',
      emptyBureauWorld(),
      (params) => {
        if (params['status'] !== 'pending') return pageOf([]);
        // The navigation's read of the waiting reviews names no limit; the Reviews page's own does.
        return params['limit'] === undefined ? leftBehind.promise : pageOf(waiting);
      },
    );
    const calls = () => stub!.callsTo('bureau.reviews.list').length;
    await waitFor(() => expect(calls()).toBe(1));
    router.navigate('/reviews');
    await waitFor(() => expect(container.textContent).toContain(REVIEWS_COPY.allCaughtUp));
    await quietFor(50);
    expect(queryClient.isFetching()).toBe(1);

    // The failure belongs to a read this page did not make, so it asks for nothing.
    const arrival = calls();
    leftBehind.reject(new StubFault('EngineFailure', 500, 'The Bureau broke.'));
    expect(await quietReads()).toBe(arrival);

    waiting = [APPROVAL];
    send('review.requested');
    expect(await quietReads()).toBe(arrival + 2);
    expect(rows(container)).toHaveLength(1);
  });
});

describe('a decision that took effect', () => {
  test('refreshes each generated page once after approval and still forwards external invalidations', async () => {
    const world = emptyBureauWorld({ reviews: [APPROVAL] });
    stub = installBureauWorld(world);
    router.navigate('/reviews', { replace: true });
    const clients: QueryClient[] = [];
    const { container, findByRole } = render(Harness, {
      props: {
        client: new HttpClient({ baseUrl: 'http://localhost/api' }),
        scopes: AUTHORIZATION_SCOPES,
        onQueryClient: (client: QueryClient) => clients.push(client),
      },
    } as never);
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    const baseline = stub.callsTo('bureau.reviews.list').length;
    const pending = Promise.withResolvers<{ reviews: []; nextPageToken: null; total: 0 }>();
    const resolved = Promise.withResolvers<{ reviews: []; nextPageToken: null; total: 0 }>();
    stub.on('bureau.reviews.list', (params) =>
      params['status'] === 'pending' ? pending.promise : resolved.promise,
    );
    try {
      await approveRefund(findByRole);
      await waitFor(() =>
        expect(stub?.callsTo('bureau.reviews.list').length).toBeGreaterThanOrEqual(baseline + 2),
      );
      await quietFor(50);
      const statuses = stub
        .callsTo('bureau.reviews.list')
        .slice(baseline)
        .map((call) => call.params['status']);
      expect(statuses).toHaveLength(2);
      expect(statuses).toContain('pending');
      expect(statuses).toContain('resolved');
      pending.resolve({ reviews: [], nextPageToken: null, total: 0 });
      resolved.resolve({ reviews: [], nextPageToken: null, total: 0 });
      await waitFor(() => expect(clients[0]!.isFetching({ queryKey: ['backchannel'] })).toBe(0));
      await clients[0]!.invalidateQueries({ queryKey: ['reviews'] });
      await quietFor(50);
      expect(stub.callsTo('bureau.reviews.list')).toHaveLength(baseline + 4);
    } finally {
      pending.resolve({ reviews: [], nextPageToken: null, total: 0 });
      resolved.resolve({ reviews: [], nextPageToken: null, total: 0 });
    }
  });

  /** Answers as the Bureau does: the decision is committed, so the review leaves the pending list, and then the write fails. */
  function writeFails(world: BureauWorld, decidedId: string): void {
    stub?.on('bureau.reviews.resolve', () => {
      world.reviews = world.reviews.filter((review) => review.id !== decidedId);
      return {
        id: decidedId,
        kind: 'tool-approval',
        decision: 'approve',
        receipt: 'applied',
        warning: 'APPROVAL_OUTCOME_NOT_WRITTEN',
      };
    });
  }

  const decided = toolApprovalFixture({
    id: 'approval:run-a:call-1',
    runId: 'run-a',
    sessionId: 'session-a',
    requestedAt: Date.now() - 200_000,
  });

  for (const others of [0, 1]) {
    test(`is told on the page after the review has left the list (${others} other review)`, async () => {
      const other = toolApprovalFixture({
        id: 'approval:run-b:call-1',
        runId: 'run-b',
        sessionId: 'session-b',
        requestedAt: Date.now() - 100_000,
      });
      const world = emptyBureauWorld({ reviews: others === 0 ? [decided] : [decided, other] });
      stub = installBureauWorld(world);
      router.navigate('/reviews', { replace: true });
      const { container, findByRole, findByText, queryByText } = render(Harness, {
        props: {
          client: new HttpClient({ baseUrl: 'http://localhost/api' }),
          scopes: AUTHORIZATION_SCOPES,
        },
      } as never);
      await waitFor(() => expect(rows(container).length).toBe(1 + others));
      await openRow(container, 0);
      writeFails(world, decided.id);
      const reads = stub.callsTo('bureau.reviews.list').length;

      await approveRefund(findByRole);

      // The refetch drops the decided review, and the warning is still on the page.
      await waitFor(() => expect(rows(container).length).toBe(others));
      await findByText(REVIEWS_COPY.outcomeNotWritten.title);
      expect(container.textContent).toContain(REVIEWS_COPY.outcomeNotWritten.message);
      expect(queryByText(REVIEWS_COPY.approvalFailed.approve)).toBeNull();
      expect(stub.callsTo('bureau.reviews.list').length).toBeGreaterThan(reads);
    });
  }

  test('stays until the operator dismisses it', async () => {
    const world = emptyBureauWorld({ reviews: [decided] });
    stub = installBureauWorld(world);
    router.navigate('/reviews', { replace: true });
    const { container, findByRole, findByText, queryByText } = render(Harness, {
      props: {
        client: new HttpClient({ baseUrl: 'http://localhost/api' }),
        scopes: AUTHORIZATION_SCOPES,
      },
    } as never);
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    writeFails(world, decided.id);
    await approveRefund(findByRole);
    await findByText(REVIEWS_COPY.outcomeNotWritten.title);

    await fireEvent.click(await findByRole('button', { name: /dismiss/i }));
    await waitFor(() =>
      expect(queryByText(REVIEWS_COPY.outcomeNotWritten.title)?.textContent ?? null).toBeNull(),
    );
  });

  test('does not hide a Conflict that is a lost race, which is a decision that was not recorded', async () => {
    const { container, findByRole, findByText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.reviews.resolve', () => {
      throw new StubFault('Conflict', 409, 'Another resolver won.', {
        reason: 'Another resolver won.',
      });
    });
    await approveRefund(findByRole);
    await findByText(new RegExp(REVIEWS_COPY.approvalFailed.approve));
  });
});

describe('what became of a decision', () => {
  test('is shown with the review it was about, and not beside another one', async () => {
    const first = toolApprovalFixture({
      id: 'approval:run-a:call-1',
      runId: 'run-a',
      sessionId: 'session-a',
      requestedAt: Date.now() - 200_000,
    });
    const second = toolApprovalFixture({
      id: 'approval:run-b:call-1',
      runId: 'run-b',
      sessionId: 'session-b',
      requestedAt: Date.now() - 100_000,
    });
    const { container, findByRole, findByText, queryByText } = open({ reviews: [first, second] });
    await waitFor(() => expect(rows(container).length).toBe(2));
    await openRow(container, 0);
    stub?.on('bureau.reviews.resolve', () => {
      throw new Error('The Bureau broke.');
    });
    await approveRefund(findByRole);
    await findByText(new RegExp(REVIEWS_COPY.approvalFailed.approve));

    // The other review, opened, carries no trace of the first one's failure.
    await openRow(container, 1);
    await waitFor(() =>
      expect(
        queryByText(new RegExp(REVIEWS_COPY.approvalFailed.approve))?.outerHTML ?? null,
      ).toBeNull(),
    );
  });
});

describe('a decision the Bureau gated again', () => {
  test('says the approval is still waiting and the tool did not run', async () => {
    const { container, findByRole, findByText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.reviews.resolve', () => ({
      id: APPROVAL.id,
      kind: 'tool-approval',
      decision: 'approve',
      receipt: 'superseded',
    }));
    await approveRefund(findByRole);
    await findByText(REVIEWS_COPY.superseded);
    expect(rows(container).length).toBe(1);
  });
});

describe('a decision on a review that changed while it was read (COR-1714)', () => {
  test('sends the round the row showed', async () => {
    const approval = toolApprovalFixture({ round: 2, requestedAt: Date.now() - 120_000 });
    const { container, findByRole } = open({ reviews: [approval] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await approveRefund(findByRole);
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve').length).toBe(1));
    expect(stub?.callsTo('bureau.reviews.resolve')[0]?.params).toEqual({
      id: approval.id,
      decision: 'approve',
      decisionSurface: 'reviews',
      round: 2,
    });
  });

  test('says it changed and was not decided, and reads the review again', async () => {
    const { container, findByRole, findByText, queryByText } = open({ reviews: [APPROVAL] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.reviews.resolve', () => {
      throw new StubFault('Conflict', 409, 'The review moved on.', {
        reason: 'REVIEW_ROUND_CHANGED',
      });
    });
    const reads = stub?.callsTo('bureau.reviews.list').length ?? 0;

    await approveRefund(findByRole);

    await findByText(new RegExp(REVIEWS_COPY.roundChanged.title));
    expect(container.textContent).toContain(REVIEWS_COPY.roundChanged.message);
    expect(queryByText(new RegExp(REVIEWS_COPY.approvalFailed.approve))).toBeNull();
    expect(container.textContent).not.toContain('REVIEW_ROUND_CHANGED');
    await waitFor(() => expect(stub?.callsTo('bureau.reviews.list').length).toBeGreaterThan(reads));
    expect(rows(container).length).toBe(1);
  });
});

describe('answering a Bureau question', () => {
  test('is a text field when the question declares no schema, sent through bureau.tasks.respond', async () => {
    const { container, findByLabelText, getByRole } = open({ reviews: [QUESTION] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.tasks.respond', () => RESPONDED);
    await fireEvent.input(await findByLabelText('Your answer'), { target: { value: 'staging' } });
    await fireEvent.click(getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(stub?.callsTo('bureau.tasks.respond').length).toBe(1));
    expect(stub?.callsTo('bureau.tasks.respond')[0]?.params).toMatchObject({
      taskId: QUESTION.runId,
      answer: 'staging',
      signalName: QUESTION.signalName,
    });
    expect(stub?.callsTo('bureau.reviews.resolve')).toEqual([]);
  });

  test('retries an answer whose response was lost under the same message identifier, and a changed answer under a new one', async () => {
    const { container, findByLabelText, getByRole } = open({ reviews: [QUESTION] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    let lost = true;
    stub?.on('bureau.tasks.respond', () => {
      // The Bureau applied the answer, but the response never arrived.
      if (lost) throw new Error('The response was lost.');
      return RESPONDED;
    });
    const field = await findByLabelText('Your answer');
    const identifiers = () =>
      stub?.callsTo('bureau.tasks.respond').map((call) => call.params['messageId']);
    const send = async (count: number) => {
      await fireEvent.click(getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(identifiers()?.length).toBe(count));
      await waitFor(() =>
        expect(getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false),
      );
    };

    await fireEvent.input(field, { target: { value: 'staging' } });
    await send(1);
    await send(2);
    await fireEvent.input(field, { target: { value: 'production' } });
    await send(3);
    lost = false;
    await send(4);

    const [first, retry, changed, changedRetry] = identifiers() ?? [];
    expect(retry).toBe(first);
    expect(changed).not.toBe(first);
    expect(changedRetry).toBe(changed);
  });

  test('says the answer was not sent when the Bureau refuses it', async () => {
    const { container, findByLabelText, findByText, getByRole } = open({ reviews: [QUESTION] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.tasks.respond', () => {
      throw new Error('The Bureau broke.');
    });
    await fireEvent.input(await findByLabelText('Your answer'), { target: { value: 'staging' } });
    await fireEvent.click(getByRole('button', { name: 'Send' }));
    await findByText(/could not be sent/);
    expect(rows(container).length).toBe(1);
  });

  const CHOICES = humanWaitFixture({
    id: 'human-wait:run-3:environment:0',
    runId: 'run-3',
    sessionId: 'session-3',
    requestedAt: Date.now() - 80_000,
    prompt: 'Which environment?',
    inputSchema: { type: 'string', enum: ['staging', 'production'] },
  });

  test('draws a choice question as options, answered by pressing one', async () => {
    const { container, findByRole } = open({ reviews: [CHOICES] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.tasks.respond', () => RESPONDED);
    await fireEvent.click(await findByRole('radio', { name: 'production' }));
    await waitFor(() => expect(stub?.callsTo('bureau.tasks.respond').length).toBe(1));
    expect(stub?.callsTo('bureau.tasks.respond')[0]?.params).toMatchObject({
      answer: 'production',
    });
  });

  test('says a question answered elsewhere is no longer waiting, not a failure (COR-2426)', async () => {
    const { container, findByRole, findByTestId } = open({ reviews: [CHOICES] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.tasks.respond', () => {
      throw new StubFault('Conflict', 409, 'The task has no open wait for signal "environment"', {
        reason: 'REVIEW_ALREADY_RESOLVED',
      });
    });

    await fireEvent.click(await findByRole('radio', { name: 'production' }));

    const gone = await findByTestId('review-gone');
    expect(gone.textContent).toContain(REVIEWS_COPY.noLongerWaiting.message);
    expect(container.ownerDocument.querySelector('.cinder-toast')).toBeNull();
  });

  test('shows what the agent said when it asked, under its first words, apart from the question (COR-2426)', async () => {
    const said = 'I found two release branches and need your pick before I tag one.';
    const { container, findByTestId } = open({ reviews: [{ ...CHOICES, said }] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);

    const disclosure = await findByTestId('review-said');
    expect(disclosure.textContent).toContain('said');
    expect(disclosure.textContent).toContain('I found two release branches');
    const trigger = disclosure.querySelector('summary');
    if (!trigger) throw new Error('Missing context disclosure');
    await fireEvent.click(trigger);
    await waitFor(() => expect(disclosure.textContent).toContain(said));
    expect(disclosure.textContent?.split('I found two release branches')).toHaveLength(2);
    await fireEvent.click(trigger);
    expect(trigger.textContent).toContain('I found two release branches');
    // The question itself is still the pane's heading, not repeated in the disclosure.
    expect(disclosure.textContent?.includes(CHOICES.prompt ?? '')).toBe(false);
  });

  test('picks the numbered choice when a number key is pressed, and says the keys do', async () => {
    const { container, findByText, findByRole } = open({ reviews: [CHOICES] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.tasks.respond', () => RESPONDED);
    await findByRole('radio', { name: 'staging' });
    // The hint says the real range: the question has two choices, not nine.
    await findByText(REVIEWS_COPY.pickHint(2));
    expect(press('2', true)).toBe(false);
    expect(stub?.callsTo('bureau.tasks.respond')).toEqual([]);
    expect(press('2')).toBe(true);
    await waitFor(() => expect(stub?.callsTo('bureau.tasks.respond').length).toBe(1));
    expect(stub?.callsTo('bureau.tasks.respond')[0]?.params).toMatchObject({
      answer: 'production',
    });
  });

  test('does nothing for a number past the last choice, or for a question with no choices', async () => {
    const { container, findByRole } = open({ reviews: [CHOICES] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByRole('radio', { name: 'staging' });
    press('9');
    expect(stub?.callsTo('bureau.tasks.respond')).toEqual([]);
  });

  test('sends a yes or no as the JSON the Bureau reads back', async () => {
    const yesNo = humanWaitFixture({
      id: 'human-wait:run-4:ship:0',
      runId: 'run-4',
      sessionId: 'session-4',
      prompt: 'Ship it?',
      inputSchema: { type: 'boolean' },
    });
    const { container, findByRole } = open({ reviews: [yesNo] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    stub?.on('bureau.tasks.respond', () => RESPONDED);
    await fireEvent.click(await findByRole('radio', { name: 'Yes' }));
    await waitFor(() => expect(stub?.callsTo('bureau.tasks.respond').length).toBe(1));
    expect(stub?.callsTo('bureau.tasks.respond')[0]?.params).toMatchObject({ answer: 'true' });
  });
});

describe('an engine review', () => {
  test('says which workflow asked, at which step, and what its author says (rows 25o to 25q, COR-2426)', async () => {
    const pending = weftPending({
      step: 'Collect merged changes',
      message: 'Here is the draft. Approve it to publish, or send it back with a note.',
      artifact: {
        title: 'Release notes for 2.4',
        release: 'Release 2.4',
        summary: 'Refunds now ask for approval before money moves. Order lookups are faster.',
      },
    });
    const { container, findByTestId, getByRole } = open({
      weftReviews: [pending],
      workflowNames: { [pending.workflowId]: 'release-notes' },
    });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);

    // The heading is the draft's own title, not its review type (row 25o), and the list row says
    // the same.
    await waitFor(() =>
      expect(getByRole('heading', { level: 2, name: 'Release notes for 2.4' })).not.toBeNull(),
    );
    expect(rows(container)[0]?.textContent).toContain('Release notes for 2.4');
    expect(rows(container)[0]?.textContent?.includes(pending.reviewType)).toBe(false);
    // The draft is said once, as flat rows in one Draft block with one copy button (row 25p).
    const fields = await findByTestId('review-draft-fields');
    expect(fields.textContent).toContain('Release');
    expect(fields.textContent).toContain('Release 2.4');
    expect(fields.textContent).toContain('Refunds now ask for approval before money moves.');
    expect(container.querySelectorAll('.cinder-payload-inspector')).toHaveLength(0);
    expect(container.querySelectorAll('.ib-review-draft button[aria-label]').length).toBe(1);
    const source = await findByTestId('review-source');
    // Each piece is its own element, set apart by space and never by a comma.
    expect(
      [...source.children].map((piece) => piece.textContent?.replace(/\s+/g, ' ').trim()),
    ).toEqual([
      'Asked by the Release notes workflow',
      'step Collect merged changes',
      expect.stringMatching(/^waiting /),
    ]);
    const intro = await findByTestId('review-intro');
    expect(intro.textContent).toBe(
      'Here is the draft. Approve it to publish, or send it back with a note.',
    );
    expect(container.querySelector('.ib-review-detail__eyebrow')?.textContent).toBe(
      'Review requested by a workflow',
    );
  });

  test('draws a Markdown artifact as rendered Markdown, not as a field row', async () => {
    const markdown =
      '## Refund policy update\n\n| Amount | Approver |\n| --- | --- |\n| Up to $25 | Tool runner |';
    const pending = weftPending({ artifact: { markdown } });
    const { container, getByRole } = open({ weftReviews: [pending] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);

    await waitFor(() =>
      expect(getByRole('heading', { name: 'Refund policy update' })).not.toBeNull(),
    );
    expect(container.querySelector('[data-testid="review-draft-fields"]')).toBeNull();
    expect(
      container.querySelector('.ib-review-draft .cinder-markdown-content td')?.textContent,
    ).toBe('Up to $25');
  });

  test('is approved from its own bar as the caller, and goes from the list', async () => {
    const { container, findByRole } = open({ weftReviews: [weftPending()] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await fireEvent.click(await findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(stub?.weftDecisions.length).toBe(1));
    expect(stub?.weftDecisions[0]).toMatchObject({
      reviewId: 'weft-review-1',
      body: { decision: 'approved', reviewer: 'tester' },
    });
    await waitFor(() => expect(rows(container).length).toBe(0));
    expect(stub?.callsTo('bureau.reviews.resolve')).toEqual([]);
  });

  test('is sent back with the note typed, which the workflow reads as what to change', async () => {
    const { container, findByRole, getByLabelText } = open({ weftReviews: [weftPending()] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await fireEvent.input(getByLabelText('Note Optional'), {
      target: { value: '  Fix clause 4.  ' },
    });
    await fireEvent.click(await findByRole('button', { name: 'Send back' }));
    await waitFor(() => expect(stub?.weftDecisions.length).toBe(1));
    expect(stub?.weftDecisions[0]).toMatchObject({
      reviewId: 'weft-review-1',
      body: { decision: 'needs-changes', reviewer: 'tester', feedback: 'Fix clause 4.' },
    });
  });

  test('is decided by Send back and Approve, with a note, and has no Deny and no reviewer field', async () => {
    const { container, findByRole, getByLabelText, getByText, queryByRole, queryByLabelText } =
      open({ weftReviews: [weftPending()] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    expect(await findByRole('button', { name: 'Send back' })).not.toBeNull();
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(queryByRole('button', { name: 'Submit decision' })).toBeNull();
    expect(queryByLabelText(/Reviewer/)).toBeNull();
    expect(getByLabelText('Note Optional')).not.toBeNull();
    expect(getByText(REVIEWS_COPY.workflow.noteDescription)).not.toBeNull();
    expect(getByText(REVIEWS_COPY.workflow.footer)).not.toBeNull();
    expect(getByText(REVIEWS_COPY.workflowEyebrow)).not.toBeNull();
    expect(container.textContent).not.toContain('Reason (required to reject)');
  });

  test('links to the workflow it is a review of, in its source line', async () => {
    const { container, findByTestId } = open({ weftReviews: [weftPending()] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    const source = await findByTestId('review-source');
    expect(source.querySelectorAll('a')[0]?.getAttribute('href')).toBe(
      '/runs/wf_4a9f8c31e7b2d05a6f912c10',
    );
  });

  test('is not decided by the keys, which approve and deny a tool', async () => {
    const { container, findByRole } = open({ weftReviews: [weftPending()] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByRole('button', { name: 'Approve' });
    press('a');
    press('d');
    expect(stub?.weftDecisions).toEqual([]);
    expect(stub?.callsTo('bureau.reviews.resolve')).toEqual([]);
  });
});

describe('the Done tab', () => {
  const resolution = (decision: 'approve' | 'deny', at: number) => ({
    decision,
    decidedBy: 'owner:steve',
    decidedByName: 'Steve',
    decidedAt: at,
    ...(decision === 'deny' ? { reason: 'Wrong customer.' } : {}),
  });
  const approved = toolApprovalFixture({
    id: 'approval:run-a:call-1',
    runId: 'run-a',
    sessionId: 'session-a',
    status: 'approved',
    resolution: resolution('approve', Date.now() - 60_000),
  });
  const denied = toolApprovalFixture({
    id: 'approval:run-b:call-1',
    runId: 'run-b',
    sessionId: 'session-b',
    status: 'denied',
    resolution: resolution('deny', Date.now() - 30_000),
  });
  const answered = humanWaitFixture({
    id: 'human-wait:run-c:environment:0',
    runId: 'run-c',
    sessionId: 'session-c',
    status: 'approved',
    resolution: { decidedBy: 'steve', decidedAt: Date.now() - 90_000, answerDigest: 'sha256:abc' },
  });
  const decidedEngine: ReviewListEntry = {
    status: 'completed',
    reviewId: 'weft-review-2',
    workflowId: 'wf_decided',
    artifact: {},
    reviewType: 'Contract approval',
    reviewers: ['ops@example.com'],
    allowPartial: false,
    createdAt: Date.now() - 400_000,
    decision: 'needs-changes',
    reviewer: 'ops@example.com',
    feedback: 'Fix clause 4.',
    timestamp: Date.now() - 120_000,
  };

  test('lists what was decided, the latest decision first, and not what is waiting', async () => {
    const { container, getByRole } = open(
      { reviews: [APPROVAL, approved, denied, answered], weftReviews: [decidedEngine] },
      AUTHORIZATION_SCOPES,
      '/reviews?tab=done',
    );
    await waitFor(() => expect(rows(container).length).toBe(4));
    expect(getByRole('radio', { name: /^Done\s*,\s*4$/, checked: true })).not.toBeNull();
    const labels = rows(container).map((row) => row.textContent ?? '');
    expect(labels[0]).toContain('Denied');
    expect(labels[1]).toContain('Approved');
    expect(labels[2]).toContain('Answered');
    expect(labels[3]).toContain('Changes requested');
    expect(container.textContent).not.toContain('Refund order-1001? Waiting');
    expect(
      stub?.callsTo('bureau.reviews.list').some((call) => call.params['status'] === 'resolved'),
    ).toBe(true);
  });

  for (const [status, cardState, notice] of [
    ['canceled', 'cancelled', undefined],
    ['revoked', 'unavailable', REVIEWS_COPY.approvalClosed.revoked],
    ['superseded', 'unavailable', REVIEWS_COPY.approvalClosed.superseded],
    ['expired', 'expired', REVIEWS_COPY.approvalClosed.expiredRefund],
  ] as const) {
    test(`opens a ${status} approval as a truthful read-only record`, async () => {
      const approval = toolApprovalFixture({ status });
      const { container, queryByRole } = open(
        { reviews: [approval] },
        AUTHORIZATION_SCOPES,
        '/reviews?tab=done',
      );
      await waitFor(() => expect(rows(container).length).toBe(1));
      await openRow(container, 0);
      const card = container.querySelector('[data-cinder-layout="detail"]');
      expect(card?.getAttribute('data-cinder-state')).toBe(cardState);
      if (notice !== undefined) expect(card?.textContent).toContain(notice);
      expect(queryByRole('button', { name: /^Approve$/ })).toBeNull();
      expect(queryByRole('button', { name: /^Deny$/ })).toBeNull();
    });
  }

  test('counts every decided review in its segment, beyond the page it has read (COR-2426)', async () => {
    // Thirty decided reviews: the tab reads 25 at a time, and the Bureau says how many there are.
    const decided = Array.from({ length: 30 }, (_, index) =>
      toolApprovalFixture({
        id: `approval:run-${String(index)}:call-1`,
        runId: `run-${String(index)}`,
        sessionId: `session-${String(index)}`,
        status: 'approved',
        resolution: resolution('approve', Date.now() - 60_000 - index * 1_000),
      }),
    );
    const { container, getByRole } = open(
      { reviews: decided },
      AUTHORIZATION_SCOPES,
      '/reviews?tab=done',
    );
    await waitFor(() => expect(rows(container).length).toBe(25));
    expect(getByRole('radio', { name: /^Done\s*,\s*30$/, checked: true })).not.toBeNull();
  });

  test('is opened from the tab, and the Waiting tab does not list what is decided', async () => {
    const { container, findByRole } = open({ reviews: [APPROVAL, approved] });
    await waitFor(() => expect(rows(container).length).toBe(1));
    await fireEvent.click(await findByRole('radio', { name: /^Done/ }));
    await waitFor(() => expect(router.search.get('tab')).toBe('done'));
    await waitFor(() => expect(rows(container).length).toBe(1));
    expect(rows(container)[0]?.textContent).toContain('Approved');
  });

  test('shows a decided review read only, with who decided it and the reason', async () => {
    const { container, queryByRole, findByText } = open(
      { reviews: [denied] },
      AUTHORIZATION_SCOPES,
      '/reviews?tab=done',
    );
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    await findByText('Wrong customer.', { exact: true });
    const resolved = container.querySelector('.cinder-approval-card__outcome');
    expect(resolved?.textContent).toContain('Denied');
    expect(resolved?.textContent).toContain('Denied by Steve');
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(container.textContent).toContain('Refund');
  });

  test('says an answer was sent without showing it', async () => {
    const { container, findByTestId } = open(
      { reviews: [answered] },
      AUTHORIZATION_SCOPES,
      '/reviews?tab=done',
    );
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    const resolved = await findByTestId('review-resolution');
    expect(resolved.textContent).toContain(REVIEWS_COPY.answerRecorded);
    expect(container.textContent).not.toContain('sha256:abc');
    expect(container.querySelector('input, textarea')).toBeNull();
  });

  test('shows a decided workflow review with the decision and no form', async () => {
    const { container, queryByRole, findByTestId } = open(
      { weftReviews: [decidedEngine] },
      AUTHORIZATION_SCOPES,
      '/reviews?tab=done',
    );
    await waitFor(() => expect(rows(container).length).toBe(1));
    await openRow(container, 0);
    const resolved = await findByTestId('review-resolution');
    expect(resolved.textContent).toContain('Changes requested');
    expect(resolved.textContent).toContain('Fix clause 4.');
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(queryByRole('button', { name: 'Send back' })).toBeNull();
  });

  test('says nothing was decided with the first-use kind of empty state', async () => {
    const { findByText } = open({ reviews: [APPROVAL] }, AUTHORIZATION_SCOPES, '/reviews?tab=done');
    await findByText(REVIEWS_COPY.nothingDecided);
  });

  test('reads more when asked: a page at a time', async () => {
    const many = Array.from({ length: 27 }, (_, index) =>
      toolApprovalFixture({
        id: `approval:run-${String(index)}:call-1`,
        runId: `run-${String(index)}`,
        sessionId: `session-${String(index)}`,
        status: 'approved',
        resolution: resolution('approve', Date.now() - index * 1_000),
      }),
    );
    const { container, findByRole } = open(
      { reviews: many },
      AUTHORIZATION_SCOPES,
      '/reviews?tab=done',
    );
    await waitFor(() => expect(rows(container).length).toBe(25));
    await fireEvent.click(await findByRole('button', { name: REVIEWS_COPY.loadMore }));
    await waitFor(() => expect(rows(container).length).toBe(27));
    const resolved = stub
      ?.callsTo('bureau.reviews.list')
      .filter((call) => call.params['status'] === 'resolved');
    expect(resolved?.map((call) => call.params['pageToken'])).toEqual([undefined, '25']);
  });

  test('does not register the keys that decide a waiting review', async () => {
    const { container } = open({ reviews: [approved] }, AUTHORIZATION_SCOPES, '/reviews?tab=done');
    await waitFor(() => expect(rows(container).length).toBe(1));
    expect(press('a')).toBe(false);
  });
});
