/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Label } = await import('./label.svelte');
const { createRawSnippet } = await import('svelte');

/** Creates a Svelte 5 Snippet that renders text content. */
function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
  }));
}

describe('Label rendering', () => {
  test('renders a <label> with for attribute matching the for prop', () => {
    const { container } = render(Label, {
      for: 'username',
      children: textSnippet('Username'),
    });
    const label = container.querySelector('label');
    expect(label).not.toBeNull();
    expect(label?.getAttribute('for')).toBe('username');
    expect(label?.textContent?.trim()).toContain('Username');
  });

  test('applies cinder-label class', () => {
    const { container } = render(Label, {
      for: 'a',
      children: textSnippet('Hi'),
    });
    expect(container.querySelector('.cinder-label')).not.toBeNull();
  });

  test('class prop merges with cinder-label', () => {
    const { container } = render(Label, {
      for: 'a',
      class: 'extra',
      children: textSnippet('Hi'),
    });
    const label = container.querySelector('label');
    expect(label?.classList.contains('cinder-label')).toBe(true);
    expect(label?.classList.contains('extra')).toBe(true);
  });

  test('required prop renders a decorative dot', () => {
    const { container } = render(Label, {
      for: 'a',
      required: true,
      children: textSnippet('Email'),
    });
    const dot = container.querySelector('.cinder-_required-marker');
    expect(dot).not.toBeNull();
    expect(dot?.querySelector('[aria-hidden="true"]')?.textContent).toBe('*');
    expect(dot?.textContent).toBe('*required');
  });

  test('renders Optional after the label text as a non-decorative marker', () => {
    const { container } = render(Label, {
      for: 'time',
      optional: true,
      children: textSnippet('Time'),
    });
    const marker = container.querySelector('.cinder-_optional-marker');
    expect(marker?.textContent).toBe('Optional');
    expect(marker?.getAttribute('aria-hidden')).toBeNull();
  });

  test('renders just the required marker when both props are present', () => {
    const { container } = render(Label, {
      for: 'time',
      optional: true,
      required: true,
      children: textSnippet('Time'),
    });
    expect(container.querySelector('.cinder-_required-marker')).not.toBeNull();
    expect(container.querySelector('.cinder-_optional-marker')).toBeNull();
  });

  test('required false omits the dot', () => {
    const { container } = render(Label, {
      for: 'a',
      children: textSnippet('Email'),
    });
    expect(container.querySelector('.cinder-_required-marker')).toBeNull();
  });

  test('disabled prop sets data-disabled on the label', () => {
    const { container } = render(Label, {
      for: 'a',
      disabled: true,
      children: textSnippet('Locked'),
    });
    expect(container.querySelector('label')?.hasAttribute('data-disabled')).toBe(true);
  });

  test('rest props (e.g. data-testid) are spread onto the label element', () => {
    const { container } = render(Label, {
      for: 'a',
      'data-testid': 'my-label',
      children: textSnippet('Hi'),
    });
    expect(container.querySelector('[data-testid="my-label"]')).not.toBeNull();
  });
});
