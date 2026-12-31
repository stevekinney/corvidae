/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: DisclosureTrigger } = await import('./disclosure-trigger.svelte');

afterEach(cleanup);

const snippet = (words: string) =>
  createRawSnippet(() => ({ render: () => `<span>${words}</span>` }));

test('`heading` draws the label as that heading, inside the summary and apart from the region', () => {
  const { container } = render(DisclosureTrigger, {
    children: snippet('Tool calls'),
    region: snippet('the calls'),
    heading: { level: 3, id: 'calls-heading', class: 'calls' },
  });

  const heading = container.querySelector('summary > h3');
  expect(heading?.id).toBe('calls-heading');
  expect(heading?.classList.contains('cinder-disclosure-trigger__label')).toBe(true);
  expect(heading?.classList.contains('calls')).toBe(true);
  expect(heading?.textContent).toBe('Tool calls');
});

test('without `heading` the label is a span', () => {
  const { container } = render(DisclosureTrigger, {
    children: snippet('Tool calls'),
    region: snippet('the calls'),
  });

  expect(container.querySelector('h1, h2, h3, h4, h5, h6')).toBeNull();
  expect(container.querySelector('summary > span.cinder-disclosure-trigger__label')).not.toBeNull();
});
