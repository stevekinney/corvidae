import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import {
  nativeGetComputedStyle,
  PortalAttachmentTest,
  render,
  restorePortalGlobalState,
  waitFor,
} from './portal-test-helpers.ts';

beforeEach(() => document.body.replaceChildren());
afterEach(restorePortalGlobalState);

/** Counts every `getComputedStyle` call, each of which can force a style recalculation. */
function countComputedStyleReads(): { readonly count: number } {
  const counter = { count: 0 };
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: (element: Element, pseudo?: string | null) => {
      counter.count += 1;
      return nativeGetComputedStyle(element, pseudo);
    },
  });
  return counter;
}

describe('createPortalAttachment computedDirection: false', () => {
  // A wrapper mounted once per table row read its source's computed style twice as it mounted,
  // and each read forced a full style recalculation: 400 of them froze a 100-row table (COR-2906).
  test('inherits a direction from a dir attribute without reading computed style', async () => {
    const source = document.createElement('div');
    source.setAttribute('dir', 'rtl');
    const target = document.createElement('div');
    document.body.append(source, target);
    const reads = countComputedStyleReads();

    render(PortalAttachmentTest, { props: { source, target, computedDirection: false } });
    await tick();

    const wrapper = target.querySelector('[data-testid="direct-portal-attachment"]');
    expect(wrapper?.getAttribute('dir')).toBe('rtl');
    expect(reads.count).toBe(0);
  });

  test('leaves a direction set only by CSS to the document, where the default reads it', async () => {
    const source = document.createElement('div');
    source.style.direction = 'rtl';
    const target = document.createElement('div');
    document.body.append(source, target);

    render(PortalAttachmentTest, { props: { source, target, computedDirection: false } });
    await tick();
    expect(
      target.querySelector('[data-testid="direct-portal-attachment"]')?.hasAttribute('dir'),
    ).toBe(false);

    const defaultTarget = document.createElement('div');
    document.body.append(defaultTarget);
    render(PortalAttachmentTest, { props: { source, target: defaultTarget } });
    await tick();
    expect(
      defaultTarget.querySelector('[data-testid="direct-portal-attachment"]')?.getAttribute('dir'),
    ).toBe('rtl');
  });

  // Turning off computed direction must not turn off the ancestry watch that rebinds the inherited
  // `lang` and theme when the source moves, which the computed-direction observer used to carry.
  test('rebinds inherited attributes to new ancestors when the source moves', async () => {
    const oldAncestor = document.createElement('div');
    oldAncestor.setAttribute('lang', 'en');
    oldAncestor.setAttribute('data-theme', 'old-theme');
    const newAncestor = document.createElement('div');
    newAncestor.setAttribute('lang', 'ar');
    newAncestor.setAttribute('data-theme', 'new-theme');
    const source = document.createElement('div');
    oldAncestor.append(source);
    const target = document.createElement('div');
    document.body.append(oldAncestor, newAncestor, target);
    const reads = countComputedStyleReads();

    render(PortalAttachmentTest, { props: { source, target, computedDirection: false } });
    await tick();
    const wrapper = target.querySelector('[data-testid="direct-portal-attachment"]');
    expect(wrapper?.getAttribute('lang')).toBe('en');

    newAncestor.append(source);
    await waitFor(() => expect(wrapper?.getAttribute('lang')).toBe('ar'));
    expect(wrapper?.getAttribute('data-theme')).toBe('new-theme');

    newAncestor.setAttribute('lang', 'he');
    await waitFor(() => expect(wrapper?.getAttribute('lang')).toBe('he'));
    oldAncestor.setAttribute('lang', 'stale');
    await tick();
    expect(wrapper?.getAttribute('lang')).toBe('he');

    const host = document.createElement('div');
    host.setAttribute('lang', 'fr');
    const shadow = host.attachShadow({ mode: 'open' });
    document.body.append(host);
    shadow.append(source);
    await waitFor(() => expect(wrapper?.getAttribute('lang')).toBe('fr'));
    expect(reads.count).toBe(0);
  });
});
