/**
 * COR-3457: deciding the last waiting review replaces the list and the pane that held focus with
 * the empty state.
 */
import { HttpClient } from '@lostgradient/weft';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';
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

describe('focus when the last review is decided', () => {
  test('goes to the empty state', async () => {
    stub = installBureauWorld(emptyBureauWorld({ reviews: [toolApprovalFixture()] }));
    router.navigate('/reviews', { replace: true });
    const { container, findByRole } = render(Harness, {
      props: {
        client: new HttpClient({ baseUrl: 'http://localhost/api' }),
        scopes: AUTHORIZATION_SCOPES,
      },
    } as never);
    await waitFor(() => expect(container.querySelector('[data-review-row]')).not.toBeNull());
    await fireEvent.click(
      container.querySelector<HTMLElement>(
        '[data-review-row] .cinder-selectable-row__primary, [data-review-row]',
      )!,
    );
    const deny = await findByRole('button', { name: 'Deny' });
    deny.focus();

    await fireEvent.click(deny);

    await waitFor(() =>
      expect(container.querySelector('[data-list-empty="reviews"]')).not.toBeNull(),
    );
    const empty = container.querySelector('[data-list-empty="reviews"]');
    await waitFor(() => expect(document.activeElement === empty).toBe(true));
  });
});
