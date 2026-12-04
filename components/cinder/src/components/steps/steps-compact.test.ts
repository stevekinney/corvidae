/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import type { StepItem, StepsProps } from './steps.types.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: Steps } = await import('./steps.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const steps: StepItem[] = [
  { id: 'account', label: 'Account', href: '#account' },
  { id: 'profile', label: 'Profile', description: 'About you', href: '#profile' },
  { id: 'review', label: 'Review' },
];

/** Geometry is the Chromium fixture's to prove; these hold the markup the compact layout needs. */
function renderSteps(props: Partial<StepsProps> = {}) {
  const { container, rerender } = render(Steps, { steps, currentStep: 1, ...props });
  const root = (): Element | null => container.querySelector('.cinder-steps');
  const caption = (): Element | null => container.querySelector('.cinder-steps__caption');
  return { container, rerender, root, caption };
}

describe('Steps compact narrow layout', () => {
  test('names the current step once more below the row, hidden from assistive technology', () => {
    const { root, caption } = renderSteps({ narrowLayout: 'compact' });
    expect(root()?.getAttribute('data-cinder-narrow-layout')).toBe('compact');
    expect(caption()?.textContent?.trim()).toBe('Profile');
    expect(caption()?.getAttribute('aria-hidden')).toBe('true');
  });

  test('keeps every step’s link, label and description for jumping and reading', () => {
    const { container } = renderSteps({ narrowLayout: 'compact' });
    const links = [...container.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['#account', '#profile']);
    expect(links[1]?.getAttribute('aria-current')).toBe('step');
    expect(links[1]?.textContent).toContain('Profile');
    expect(links[1]?.textContent).toContain('About you');
  });

  test('moves the caption with the current step and drops it when every step is complete', async () => {
    const { rerender, caption } = renderSteps({ narrowLayout: 'compact' });
    await rerender({ steps, currentStep: 2, narrowLayout: 'compact' });
    expect(caption()?.textContent?.trim()).toBe('Review');
    await rerender({ steps, currentStep: steps.length, narrowLayout: 'compact' });
    expect(caption()).toBeNull();
  });

  test('renders a snippet label in the caption too', () => {
    const label = createRawSnippet(() => ({ render: () => `<em>Invite teammates</em>` }));
    const { caption } = renderSteps({
      steps: [{ id: 'invite', label }],
      currentStep: 0,
      narrowLayout: 'compact',
    });
    expect(caption()?.querySelector('em')?.textContent).toBe('Invite teammates');
  });

  test.each<[string, Partial<StepsProps>]>([
    ['the default', {}],
    ['the stacked layout', { narrowLayout: 'stacked' }],
    ['a vertical stepper', { narrowLayout: 'compact', orientation: 'vertical' }],
    ['a checklist', { narrowLayout: 'compact', variant: 'checklist' }],
    ['a status list', { narrowLayout: 'compact', variant: 'status' }],
  ])('adds nothing to %s', (_name, props) => {
    const { root, caption } = renderSteps(props);
    expect(root()?.hasAttribute('data-cinder-narrow-layout')).toBe(false);
    expect(caption()).toBeNull();
  });
});
