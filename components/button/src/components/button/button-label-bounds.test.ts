/**
 * COR-2339: a long label never widens a Button past its container. The button caps at the
 * container's inline size, the label wraps onto a second line, and the full words stay the
 * accessible name. happy-dom has no layout engine, so the "no horizontal overflow" half pins the
 * CSS that produces it (the cap and the wrapping, with no clipping or ellipsis) and the narrow
 * container half checks the rendered structure and name.
 */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

setupHappyDom();
const { cleanup, render } = await import('@testing-library/svelte');
const { default: Button } = await import('./button.svelte');
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const css = readFileSync(new URL('./button.css', import.meta.url), 'utf8');
const LONG_LABEL = 'Schedule the weekly review for every Friday afternoon at four';

describe('a long Button label is bounded by its container', () => {
  test('the button caps at its container and its words wrap instead of being clipped', () => {
    // Every button, whether its words come from `label` or from children, wraps and stays inside
    // its container; a second line grows the button rather than cutting the label.
    const root = declarationsFor(css, '.cinder-button');
    expect(root.get('white-space')).toBe('normal');
    expect(root.get('overflow-wrap')).toBe('break-word');
    expect(root.get('max-inline-size')).toBe('100%');

    const label = declarationsFor(css, '.cinder-button__label');
    expect(label.has('overflow')).toBe(false);
    expect(label.has('text-overflow')).toBe(false);
    expect(label.has('white-space')).toBe(false);
    // The label can shrink to the capped button, or `break-word` never gets to break a long token.
    expect(label.get('min-inline-size')).toBe('0');
  });

  test('a loading button lets a wrapped label stay wrapped instead of spilling out', () => {
    expect(declarationsFor(css, '.cinder-button[data-cinder-loading]').has('white-space')).toBe(
      false,
    );
  });

  test('a loading button with its words as children keeps them on one line', () => {
    // Children text has no label box for the no-shrink rule to hold, so the spinner would
    // otherwise take its room and wrap a short label such as "Manage plan".
    // The condition sits in `:where()`, which adds no specificity, so a component that lets its
    // own button wrap still wins over this rule.
    expect(
      declarationsFor(
        css,
        '.cinder-button[data-cinder-loading]:where(:not(:has(> .cinder-button__label)))',
      ).get('white-space'),
    ).toBe('nowrap');
    expect(css).not.toContain('[data-cinder-loading]:not(:has(');
  });

  test('a wrapped label is centred whether the button is a link or a form button', () => {
    expect(declarationsFor(css, '.cinder-button').get('text-align')).toBe('center');
  });

  test('the icons and the shortcut hint keep their room while the label gives it up', () => {
    expect(declarationsFor(css, '.cinder-button__icon').get('flex-shrink')).toBe('0');
    expect(declarationsFor(css, '.cinder-button__shortcut').get('flex-shrink')).toBe('0');
  });

  test('a loading label keeps its words and lets the spinner overflow into the padding', () => {
    // The script pins the resting width while loading and the spinner joins the row, so a label
    // that could shrink would take the whole shortfall by rewrapping and the button would grow.
    expect(declarationsFor(css, '.cinder-button[data-cinder-loading]::after').get('flex')).toBe(
      'none',
    );
    const loadingLabel = declarationsFor(
      css,
      '.cinder-button[data-cinder-loading] > .cinder-button__label',
    );
    expect(loadingLabel.get('flex-shrink')).toBe('0');
    // A label already wrapped at rest stays inside the button rather than growing to its words.
    expect(loadingLabel.get('max-inline-size')).toBe('100%');
  });

  test('a loading button renders its label in the bounded box with the loading marker', () => {
    const { getByRole } = render(Button, {
      props: { variant: 'primary', label: 'Save', loading: true },
    });
    const button = getByRole('button', { name: 'Save' });
    expect(button.hasAttribute('data-cinder-loading')).toBe(true);
    const labelBox = button.querySelector('.cinder-button__label');
    expect(labelBox?.parentElement).toBe(button);
    expect(labelBox?.textContent).toBe('Save');
  });

  test('the root itself does not clip, so the compact hit-area extension stays reachable', () => {
    expect(declarationsFor(css, '.cinder-button').has('overflow')).toBe(false);
  });

  test('in a narrow container the label sits in its own box and the name keeps every word', () => {
    const narrow = document.createElement('div');
    narrow.style.inlineSize = '120px';
    document.body.append(narrow);
    const { getByRole } = render(Button, { target: narrow, props: { label: LONG_LABEL } });

    const button = getByRole('button', { name: LONG_LABEL });
    const labelBox = button.querySelector('.cinder-button__label');
    expect(labelBox?.parentElement).toBe(button);
    expect(labelBox?.textContent).toBe(LONG_LABEL);
    expect(button.getAttribute('aria-label')).toBeNull();
    expect(narrow.contains(button)).toBe(true);
  });

  test('an anchor button bounds its label the same way', () => {
    const { getByRole } = render(Button, { props: { label: LONG_LABEL, href: '/reviews' } });
    const link = getByRole('link', { name: LONG_LABEL });
    expect(link.querySelector('.cinder-button__label')?.textContent).toBe(LONG_LABEL);
  });
});
