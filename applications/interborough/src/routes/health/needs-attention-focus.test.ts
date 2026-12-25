/**
 * COR-3457: the last problem on Health can resolve while its action holds focus, and the card is
 * replaced by the all-clear line.
 */
import { render } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import type { AttentionRow } from './attention-rows.ts';
import NeedsAttention from './needs-attention.svelte';

const problem: AttentionRow = {
  id: 'storage',
  glyph: 'storage',
  title: 'Storage is not answering',
  description: 'The last read failed.',
  actions: [{ label: 'Open storage', href: '/storage' }],
};

describe('focus when the last problem resolves', () => {
  test('goes to the all-clear line', async () => {
    const view = render(NeedsAttention, { props: { rows: [problem] } });
    const action = view.container.querySelector<HTMLElement>('[data-attention] a');
    action?.focus();
    expect(document.activeElement === action).toBe(true);

    await view.rerender({ rows: [] });
    await tick();

    const clear = view.getByTestId('needs-attention-clear');
    expect(document.activeElement === clear).toBe(true);
  });
});
