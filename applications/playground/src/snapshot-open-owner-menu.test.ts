import { describe, expect, test } from 'bun:test';

import { openFirstOwnerPopup } from './snapshot-open-owner-menu.ts';

function trigger(): HTMLButtonElement {
  const button = document.createElement('button');
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  return button;
}

function example(...children: HTMLElement[]): HTMLElement {
  const element = document.createElement('div');
  element.className = 'example-preview';
  element.append(...children);
  return element;
}

describe('openFirstOwnerPopup', () => {
  test('opens the first popup trigger of the first example once it has mounted', async () => {
    const container = document.createElement('div');
    const first = trigger();
    const second = trigger();
    let firstClicks = 0;
    let secondClicks = 0;
    first.addEventListener('click', () => firstClicks++);
    second.addEventListener('click', () => secondClicks++);
    container.append(example(), example(second));
    document.body.append(container);

    const cleanup = openFirstOwnerPopup()(container);
    expect(firstClicks).toBe(0);

    // The first example mounts after the attachment ran, as the playground's async mounts do.
    container.firstElementChild?.append(first);
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(firstClicks).toBe(1);
    expect(secondClicks).toBe(0);
    if (typeof cleanup === 'function') cleanup();
    container.remove();
  });

  test('clicks an already-mounted trigger immediately and only once', async () => {
    const container = document.createElement('div');
    const only = trigger();
    let clicks = 0;
    only.addEventListener('click', () => clicks++);
    container.append(example(only));

    const cleanup = openFirstOwnerPopup()(container);
    // Later attribute churn re-runs the observer; the popup must not be clicked again.
    only.setAttribute('aria-expanded', 'false');
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(clicks).toBe(1);
    if (typeof cleanup === 'function') cleanup();
  });
});
