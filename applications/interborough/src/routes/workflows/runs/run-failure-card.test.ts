/** A failed run's card holds the answer; the engine's own record sits under it, behind a disclosure. */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';
import {
  getDisclosure,
  isDisclosureOpen,
  queryDisclosure,
} from '../../../lib/disclosure.test-support.ts';

import RunFailureCard from './run-failure-card.svelte';

afterEach(cleanup);

const children = createRawSnippet(() => ({ render: () => '<p>GitHub returned HTTP 503.</p>' }));
const show = (errorStack?: string) =>
  render(RunFailureCard, {
    props: { heading: 'Step 2 failed', errorStack, children, 'data-testid': 'failure' },
  });

describe('a failed run’s card', () => {
  test('keeps the engine’s message, data and stack outside the card, behind a closed disclosure', async () => {
    const { container, getByTestId } = show(
      'Error: boom: {"code":"UNKNOWN"}\n    at doThing (/Users/alice/project/file.ts:1:1)',
    );
    const trigger = getDisclosure(container, 'Error details');
    expect(isDisclosureOpen(trigger)).toBe(false);
    await fireEvent.click(trigger);
    expect(isDisclosureOpen(trigger)).toBe(true);

    const card = getByTestId('failure');
    expect(card.textContent).toContain('GitHub returned HTTP 503.');
    expect(card.contains(trigger)).toBe(false);
    expect(card.textContent).not.toContain('doThing');

    const details = container.querySelector('[data-explanation="stack"]');
    expect(details?.textContent).toContain('Error: boom');
    expect(details?.textContent).toContain('UNKNOWN');
    expect(details?.textContent).toContain('doThing');
    expect(getByTestId('stack-location').textContent).toBe('file.ts:1:1');
    expect(details?.textContent).not.toContain('/Users/alice');
  });

  test('offers no details when the engine recorded none', () => {
    expect(queryDisclosure(show().container, 'Error details')).toBeNull();
  });
});
