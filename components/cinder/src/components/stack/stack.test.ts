/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';
import type { StackProps } from './stack.types.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Stack } = await import('./stack.svelte');

afterEach(cleanup);

function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
  }));
}

// @ts-expect-error Page rhythm and a uniform gap cannot be combined.
const conflictingSpacing: StackProps = { rhythm: 'page', gap: '1rem', children: textSnippet('') };
void conflictingSpacing;

describe('Stack', () => {
  test('renders a div by default with cinder-stack class', () => {
    const { container } = render(Stack, {
      props: { children: textSnippet('content') },
    });

    const root = container.querySelector('div.cinder-stack');
    expect(root).not.toBeNull();
    expect(root?.textContent).toContain('content');
  });

  test('honors the as prop and forwards attributes', () => {
    const { container } = render(Stack, {
      props: {
        as: 'section',
        'aria-label': 'Controls',
        children: textSnippet('content'),
      },
    });

    const root = container.querySelector('section.cinder-stack');
    expect(root?.getAttribute('aria-label')).toBe('Controls');
  });

  test('threads layout props through stable custom properties and data attributes', () => {
    const { container } = render(Stack, {
      props: {
        direction: 'row',
        gap: 'var(--cinder-space-3)',
        align: 'center',
        justify: 'between',
        wrap: true,
        class: 'custom-stack',
        children: textSnippet('content'),
      },
    });

    const root = requiredInstance(container.querySelector('.cinder-stack'), HTMLElement);
    expect(root.classList.contains('custom-stack')).toBe(true);
    expect(root.getAttribute('data-cinder-direction')).toBe('row');
    expect(root.getAttribute('data-cinder-align')).toBe('center');
    expect(root.getAttribute('data-cinder-justify')).toBe('between');
    expect(root.hasAttribute('data-cinder-wrap')).toBe(true);
    expect(root.style.getPropertyValue('--_cinder-stack-gap')).toBe('var(--cinder-space-3)');
  });

  test('marks the root when using page rhythm', () => {
    const { container } = render(Stack, {
      props: { rhythm: 'page', children: textSnippet('content') },
    });

    const root = requiredInstance(container.querySelector('.cinder-stack'), HTMLElement);
    expect(root.getAttribute('data-cinder-rhythm')).toBe('page');
  });

  test('applies page steps to siblings and excludes overlays', () => {
    const css = readFileSync(new URL('./stack.css', import.meta.url), 'utf8');
    const stack = ".cinder-stack[data-cinder-rhythm='page']";
    const flow = ":not(dialog, [popover], [role='dialog'], .cinder-drawer)";
    const pageBlock = `${stack} > ${flow} ~ ${flow}`;
    expect(declarationsFor(css, stack).get('gap')).toBe('0');
    expect(declarationsFor(css, pageBlock).get('margin-block-start')).toBe('var(--cinder-space-6)');
    expect(
      declarationsFor(
        css,
        `${stack} > .cinder-section + section.cinder-section:is([popover], [role='dialog'], .cinder-drawer)`,
      ).get('margin-block-start'),
    ).toBe('0');
    expect(
      declarationsFor(
        css,
        `${pageBlock}:is( .cinder-section, :has(> .cinder-section:first-child) )`,
      ).get('margin-block-start'),
    ).toBe('var(--cinder-space-8)');
  });
});
