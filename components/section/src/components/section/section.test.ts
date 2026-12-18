/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Section } = await import('./section.svelte');

const text = (value: string) => createRawSnippet(() => ({ render: () => `<p>${value}</p>` }));

describe('Section', () => {
  test('renders a named section with the heading at the chosen level', () => {
    const { container } = render(Section, { title: 'Upcoming', level: 3, children: text('Body') });
    const heading = container.querySelector('h3');
    expect(heading?.textContent).toBe('Upcoming');
    const section = container.querySelector('section');
    expect(section?.getAttribute('aria-labelledby')).toBe(heading?.id);
  });

  test('marks a title of level 3 or deeper with its level, and level 2 with none', () => {
    const plain = render(Section, { title: 'Upcoming', children: text('Body') });
    expect(plain.container.querySelector('h2')?.hasAttribute('data-level')).toBe(false);
    plain.unmount();
    const two = render(Section, { title: 'Upcoming', level: 2, children: text('Body') });
    expect(two.container.querySelector('h2')?.hasAttribute('data-level')).toBe(false);
    two.unmount();
    for (const level of [3, 4, 5, 6] as const) {
      const view = render(Section, { title: 'Upcoming', level, children: text('Body') });
      expect(view.container.querySelector(`h${level}`)?.getAttribute('data-level')).toBe(
        String(level),
      );
      view.unmount();
    }
  });

  test('uses large titles at levels 2 and 3, and small muted titles at deeper levels', () => {
    const css = readFileSync(new URL('./section.css', import.meta.url), 'utf8');
    expect(declarationsFor(css, '.cinder-section__title').get('font-size')).toBe(
      'var(--cinder-text-lg)',
    );
    expect(declarationsFor(css, ".cinder-section__title[data-level='3']").get('font-size')).toBe(
      'var(--cinder-text-lg)',
    );
    const deeper = declarationsFor(
      css,
      ".cinder-section__title:is([data-level='4'], [data-level='5'], [data-level='6'])",
    );
    expect(deeper.get('font-size')).toBe('var(--cinder-text-sm)');
    expect(deeper.get('color')).toBe('var(--cinder-text-muted)');
  });

  test('keeps spacing beneath the header only when there is content', () => {
    const css = readFileSync(new URL('./section.css', import.meta.url), 'utf8');
    expect(declarationsFor(css, '.cinder-section__header').get('margin-block-end')).toBe(
      'var(--cinder-space-3)',
    );
    expect(declarationsFor(css, '.cinder-section__header:last-child').get('margin-block-end')).toBe(
      '0',
    );
    expect(
      declarationsFor(css, '.cinder-section__header:has(+ .cinder-section__content:empty)').get(
        'margin-block-end',
      ),
    ).toBe('0');
  });

  test('a start-aligned description fills its measure and a centred one balances', () => {
    const css = readFileSync(new URL('./section.css', import.meta.url), 'utf8');
    expect(declarationsFor(css, '.cinder-section__description').get('text-wrap')).toBe('pretty');
    expect(
      declarationsFor(
        css,
        ".cinder-section[data-cinder-size='display'] .cinder-section__description",
      ).get('text-wrap'),
    ).toBeUndefined();
    expect(
      declarationsFor(
        css,
        ".cinder-section[data-cinder-align='center'] .cinder-section__description",
      ).get('text-wrap'),
    ).toBe('balance');
  });

  test('renders the description, the action and the children, and nothing boxed', () => {
    const { container } = render(Section, {
      title: 'Upcoming',
      description: 'Next week',
      actions: text('See all'),
      children: text('Body'),
    });
    expect(container.querySelector('.cinder-section__description')?.textContent).toBe('Next week');
    expect(container.querySelector('.cinder-section__actions')?.textContent).toBe('See all');
    expect(container.querySelector('.cinder-section__content')?.textContent).toBe('Body');
    expect(container.querySelector('.cinder-card')).toBeNull();
  });

  test('omits the description, action and content parts when not given', () => {
    const { container } = render(Section, { title: 'Empty' });
    expect(container.querySelector('.cinder-section__description')).toBeNull();
    expect(container.querySelector('.cinder-section__actions')).toBeNull();
    expect(container.querySelector('.cinder-section__content')).toBeNull();
  });

  test('groups an eyebrow with the title in an hgroup, eyebrow first', () => {
    const { container } = render(Section, { title: 'Choose a plan', eyebrow: 'Pricing' });
    const hgroup = container.querySelector('hgroup');
    expect(hgroup?.firstElementChild?.textContent).toBe('Pricing');
    expect(hgroup?.querySelector('h2')?.textContent).toBe('Choose a plan');
    expect(container.querySelector('section')?.getAttribute('aria-labelledby')).toBe(
      hgroup?.querySelector('h2')?.id,
    );
  });

  test('draws no hgroup without an eyebrow, and marks only a non-default align and size', () => {
    const plain = render(Section, { title: 'Upcoming' });
    const section = plain.container.querySelector('section');
    expect(plain.container.querySelector('hgroup')).toBeNull();
    expect(section?.hasAttribute('data-cinder-align')).toBe(false);
    expect(section?.hasAttribute('data-cinder-size')).toBe(false);
    plain.unmount();
    const display = render(Section, { title: 'Pricing', align: 'center', size: 'display' });
    const marked = display.container.querySelector('section');
    expect(marked?.getAttribute('data-cinder-align')).toBe('center');
    expect(marked?.getAttribute('data-cinder-size')).toBe('display');
  });

  test('merges a custom class', () => {
    const { container } = render(Section, { title: 'A', class: 'extra' });
    expect(container.querySelector('section')?.classList.contains('extra')).toBe(true);
  });

  test('stylesheet never shrinks a section or its children and draws no box', () => {
    const css = readFileSync(new URL('./section.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.cinder-section \{[^}]*flex: none/);
    expect(css).toMatch(/\.cinder-section__content \{[^}]*display: block/);
    expect(css).toMatch(/\.cinder-section__content > :where\(\*\) \{[^}]*flex-shrink: 0/);
    expect(css).not.toMatch(/\.cinder-section \{[^}]*(border|background|box-shadow)/);
  });

  test('stylesheet styles parts by class, never by element descendant', () => {
    const css = readFileSync(new URL('./section.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/\.cinder-section[\w-]*\s+(span|p|div|a|h\d)\b/);
  });
});
