/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet, tick } from 'svelte';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Alert } = await import('./alert.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const children = createRawSnippet(() => ({ render: () => '<span>Notice</span>' }));
const disclosure = '<details><summary>More</summary><a href="#inside">Inside</a></details>';

async function dismissFocused(container: HTMLElement): Promise<void> {
  const dismiss = container.querySelector<HTMLButtonElement>('.cinder-alert__dismiss');
  if (!dismiss) throw new Error('no dismiss button');
  dismiss.focus();
  await fireEvent.click(dismiss);
  await tick();
}

describe('Alert dismiss beside a native disclosure', () => {
  test('moves focus to the summary that follows, not to what its closed details holds', async () => {
    const { container } = render(Alert, { props: { dismissible: true, children } });
    document.body.insertAdjacentHTML('beforeend', disclosure);

    await dismissFocused(container);

    expect(document.activeElement?.textContent).toBe('More');
  });

  test('moves focus back past what a closed details holds', async () => {
    document.body.innerHTML = disclosure;
    const { container } = render(Alert, { props: { dismissible: true, children } });

    await dismissFocused(container);

    expect(document.activeElement?.textContent).toBe('More');
  });
});
