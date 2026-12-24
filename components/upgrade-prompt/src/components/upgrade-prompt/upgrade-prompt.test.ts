/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: UpgradePrompt } = await import('./upgrade-prompt.svelte');

afterEach(() => cleanup());

const BASE = {
  title: 'Exports are a Pro feature',
  reason: 'Download every record as a file.',
  planName: 'Pro',
  price: '$29 / month',
};
const FORM = { action: '/checkout', fields: { plan: 'pro' } };

describe.each(['block', 'row'] as const)('UpgradePrompt %s layout', (layout) => {
  test('shows the title at its heading level, the reason, the plan and the price', () => {
    const { container } = render(UpgradePrompt, {
      ...BASE,
      layout,
      headingLevel: 2,
      href: '/pricing',
    });
    expect(screen.getByRole('heading', { level: 2, name: BASE.title })).toBeDefined();
    expect(screen.getByText(BASE.reason)).toBeDefined();
    expect(screen.getByText('Pro')).toBeDefined();
    const price = container.querySelector('.cinder-upgrade-prompt__price')!;
    expect(price.textContent).toBe('$29 / month');
    expect(price.querySelector('.cinder-upgrade-prompt__period')?.textContent).toBe(' / month');
    expect(
      container.querySelector('.cinder-upgrade-prompt')?.getAttribute('data-cinder-layout'),
    ).toBe(layout);
  });

  test('draws a link with href', () => {
    const { container } = render(UpgradePrompt, { ...BASE, layout, href: '/pricing' });
    expect(screen.getByRole('link', { name: 'Upgrade' }).getAttribute('href')).toBe('/pricing');
    expect(container.querySelector('form')).toBeNull();
  });

  test('draws a form that posts with formAction, and ignores a second submission', () => {
    const { container } = render(UpgradePrompt, { ...BASE, layout, formAction: FORM });
    const form = container.querySelector('form')!;
    expect(form.getAttribute('method')).toBe('post');
    expect(form.getAttribute('action')).toBe('/checkout');
    expect(form.querySelector('input[name="plan"]')?.getAttribute('value')).toBe('pro');
    expect(screen.getByRole('button', { name: 'Upgrade' }).getAttribute('type')).toBe('submit');
    const submit = () => {
      const event = new Event('submit', { bubbles: true, cancelable: true });
      form.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(submit()).toBe(false);
    expect(submit()).toBe(true);
  });
});

test.each([
  ['$29/month', true],
  ['$29 / month', false],
])('sets the period of %s off by a margin only without a space', (price, separate) => {
  const { container } = render(UpgradePrompt, { ...BASE, price, href: '/pricing' });
  const period = container.querySelector('.cinder-upgrade-prompt__period')!;
  expect(period.hasAttribute('data-cinder-separate')).toBe(separate);
  expect(container.querySelector('.cinder-upgrade-prompt__price')?.textContent).toBe(price);
});

test('the block puts its action in the card footer, and the row does not use a card', () => {
  const block = render(UpgradePrompt, { ...BASE, formAction: FORM });
  expect(block.container.querySelector('.cinder-card__footer form')).not.toBeNull();
  cleanup();
  const row = render(UpgradePrompt, { ...BASE, layout: 'row', formAction: FORM });
  expect(row.container.querySelector('.cinder-upgrade-prompt__action form')).not.toBeNull();
});

test('replaces every default string through props', async () => {
  const { container } = render(UpgradePrompt, {
    ...BASE,
    formAction: FORM,
    planLabel: 'Compris dans',
    callToActionLabel: 'Passer à Pro',
    loadingStatus: 'Envoi…',
  });
  await fireEvent.submit(container.querySelector('form')!);
  const text = container.textContent ?? '';
  expect(text).toContain('Envoi…');
  for (const value of ['Included in', 'Upgrade', 'Submitting']) expect(text).not.toContain(value);
});
