/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { render, cleanup } = await import('@testing-library/svelte');
const { default: PayloadInspector } = await import('./payload-inspector.svelte');

beforeEach(() => document.body.replaceChildren());
afterEach(() => cleanup());

describe('a switch outside the card (viewSwitch)', () => {
  test('draws no switch and shows the view it is given, with and without a frame', async () => {
    for (const bare of [false, true]) {
      const props = { value: { total: 3 }, label: 'Output', viewSwitch: false, bare };
      const view = render(PayloadInspector, { ...props, view: 'fields' });
      expect(view.queryByRole('radiogroup')).toBeNull();
      expect(view.queryByRole('tree')).toBeNull();
      expect(view.container.querySelector('.cinder-payload-inspector__label')?.textContent).toBe(
        'Output',
      );
      await view.rerender({ ...props, view: 'json' });
      expect(view.getByRole('tree')).not.toBeNull();
      view.unmount();
    }
  });
});
