/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { render, cleanup } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: PayloadInspector } = await import('./payload-inspector.svelte');

beforeEach(() => document.body.replaceChildren());
afterEach(() => cleanup());

const empty = createRawSnippet(() => ({
  render: () => '<p>The run failed before it produced an output.</p>',
}));

describe('a card with no payload (empty)', () => {
  test('keeps its header and says why in its body, with nothing to switch, count or copy', () => {
    const view = render(PayloadInspector, { label: 'Output', labelCode: 'notes', empty });

    expect(view.getByRole('group', { name: 'Output, notes' })).not.toBeNull();
    expect(
      view.container.querySelector(
        '.cinder-payload-inspector__header .cinder-payload-inspector__label',
      )?.textContent,
    ).toBe('Output notes');
    expect(
      view.container.querySelector('.cinder-payload-inspector__panel')?.textContent?.trim(),
    ).toBe('The run failed before it produced an output.');
    expect(view.container.querySelector('.cinder-payload-inspector__size')).toBeNull();
    expect(view.queryByRole('radiogroup')).toBeNull();
    expect(view.queryByRole('button')).toBeNull();
  });

  test('gives way to a payload once there is one', () => {
    const view = render(PayloadInspector, { value: { content: 'x' }, label: 'Output', empty });
    expect(view.container.textContent).not.toContain('The run failed');
  });

  test('is one muted line and no card without it', () => {
    const view = render(PayloadInspector, { label: 'Output' });
    expect(view.container.querySelector('.cinder-payload-inspector__header')).toBeNull();
    expect(view.container.textContent?.trim()).toBe('No payload');
  });
});
