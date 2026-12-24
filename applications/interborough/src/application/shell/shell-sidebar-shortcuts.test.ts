/**
 * The phone sidebar is a modal dialog that is not a `<dialog>` element (COR-3469), so the shell has
 * to hold the page's single-key shortcuts for it by name: `a` and `d` must not decide the approval
 * behind it.
 */
import { quietFor } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import Harness from './shared-shell.test-harness.svelte';

let stub: BureauWorldStub | undefined;
let realMatchMedia: typeof window.matchMedia;

beforeEach(() => {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  realMatchMedia = window.matchMedia;
  // A phone: every `max-width` query matches, so the sidebar is the drawer.
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
  window.matchMedia = realMatchMedia;
});

const approval = toolApprovalFixture({
  id: 'approval:run-1:call-1',
  runId: 'run-1',
  requestedAt: Date.now() - 100_000,
  approval: {
    ...toolApprovalFixture().approval,
    action: { type: 'approval', risk: 'medium', operation: { kind: 'other' } },
  } as const,
});

/** The reviews page holding one approval, under the whole shell, with a server that answers. */
async function openApproval() {
  stub = installBureauWorld(emptyBureauWorld({ reviews: [approval] }));
  const bureau = globalThis.fetch;
  // A server that does not answer holds back every control that changes something.
  installFetchImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.endsWith('/v1/health') ? Response.json({ status: 'ok' }) : bureau(input, init);
  });
  router.navigate('/reviews', { replace: true });
  const view = render(Harness);
  await waitFor(() => expect(view.container.querySelector('[data-review-row]')).not.toBeNull());
  const row = view.container.querySelector<HTMLElement>('[data-review-row]')!;
  await fireEvent.click(row.querySelector<HTMLElement>('.cinder-selectable-row__primary') ?? row);
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-cinder-approval-approve]:not([aria-disabled="true"])'),
    ).not.toBeNull(),
  );
  return view;
}

describe('the open phone sidebar holds the review shortcuts', () => {
  for (const key of ['a', 'd']) {
    test(`'${key}' decides nothing while it is open, and works once it closes`, async () => {
      const { container, findByRole } = await openApproval();
      await fireEvent.click(await findByRole('button', { name: 'Open navigation' }));
      await waitFor(() =>
        expect(container.querySelector('aside[aria-modal="true"]')).not.toBeNull(),
      );

      await fireEvent.keyDown(container.querySelector('aside[aria-modal="true"]')!, { key });
      await quietFor(100);
      expect(stub?.callsTo('bureau.reviews.resolve')).toHaveLength(0);

      await fireEvent.click(await findByRole('button', { name: 'Close navigation' }));
      await waitFor(() =>
        expect(container.querySelector('aside[aria-modal="true"]') === null).toBe(true),
      );
      await fireEvent.keyDown(window, { key });
      await waitFor(() => expect(stub?.callsTo('bureau.reviews.resolve')).toHaveLength(1));
    });
  }
});
