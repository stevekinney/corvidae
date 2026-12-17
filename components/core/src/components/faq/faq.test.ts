/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Faq } = await import('./faq.svelte');

afterEach(() => cleanup());

const ITEMS = [
  { id: 'trial', question: 'Is there a free trial?', answer: 'Yes, for 14 days.' },
  { id: 'cancel', question: 'Can I cancel?', answer: 'Yes, at any time.' },
  { id: 'refund', question: 'Do you offer refunds?', answer: 'Within 30 days.' },
];

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

describe('Faq as an accordion', () => {
  test('is the default presentation: one collapsed trigger per question', () => {
    const { container } = render(Faq, { items: ITEMS });
    const triggers = [...container.querySelectorAll('button[aria-expanded]')];
    expect(triggers.map((trigger) => trigger.textContent?.trim())).toEqual(
      ITEMS.map((item) => item.question),
    );
    expect(triggers.every((trigger) => trigger.getAttribute('aria-expanded') === 'false')).toBe(
      true,
    );
  });

  test('opens an answer on click and closes the other one unless multiple is set', async () => {
    const { container } = render(Faq, { items: ITEMS });
    const [first, second] = [...container.querySelectorAll<HTMLElement>('button[aria-expanded]')];
    await fireEvent.click(first!);
    await fireEvent.click(second!);
    expect(first?.getAttribute('aria-expanded')).toBe('false');
    expect(second?.getAttribute('aria-expanded')).toBe('true');
  });

  test('multiple keeps several answers open', async () => {
    const { container } = render(Faq, { items: ITEMS, multiple: true });
    const [first, second] = [...container.querySelectorAll<HTMLElement>('button[aria-expanded]')];
    await fireEvent.click(first!);
    await fireEvent.click(second!);
    expect(first?.getAttribute('aria-expanded')).toBe('true');
    expect(second?.getAttribute('aria-expanded')).toBe('true');
  });

  test('wraps each trigger in a level-three heading, and honours headingLevel', () => {
    const { container } = render(Faq, { items: ITEMS });
    expect(container.querySelectorAll('h3')).toHaveLength(3);
    cleanup();
    const second = render(Faq, { items: ITEMS, headingLevel: 2 });
    expect(second.container.querySelectorAll('h2')).toHaveLength(3);
  });
});

describe('Faq as a list', () => {
  test('prints every question as a heading followed by its answer, in a list', () => {
    const { container } = render(Faq, { items: ITEMS, presentation: 'list' });
    const rows = container.querySelectorAll('ul > li');
    expect(rows).toHaveLength(3);
    for (const [index, row] of [...rows].entries()) {
      expect(row.querySelector('h3')?.textContent).toBe(ITEMS[index]?.question);
      expect(row.querySelector('p')?.textContent).toBe(ITEMS[index]?.answer);
    }
    expect(container.querySelector('button')).toBeNull();
  });

  test('falls back to level three for an untyped heading level, never h0 or h9', () => {
    const { container } = render(Faq, {
      items: ITEMS,
      presentation: 'list',
      headingLevel: 9 as never,
    });
    expect(container.querySelectorAll('h3')).toHaveLength(3);
    expect(container.querySelector('h9')).toBeNull();
  });

  test('sets layout attributes only when they matter', () => {
    const plain = render(Faq, { items: ITEMS, presentation: 'list' });
    const root = required(plain.container, '.cinder-faq');
    expect(root.hasAttribute('data-cinder-columns')).toBe(false);
    expect(root.hasAttribute('data-cinder-layout')).toBe(false);
    cleanup();
    const columns = render(Faq, { items: ITEMS, presentation: 'list', columns: 3 });
    expect(required(columns.container, '.cinder-faq').getAttribute('data-cinder-columns')).toBe(
      '3',
    );
    cleanup();
    const sideBySide = render(Faq, {
      items: ITEMS,
      presentation: 'list',
      layout: 'side-by-side',
      columns: 3,
    });
    const sideRoot = required(sideBySide.container, '.cinder-faq');
    expect(sideRoot.getAttribute('data-cinder-layout')).toBe('side-by-side');
    expect(sideRoot.hasAttribute('data-cinder-columns')).toBe(false);
  });

  test('ignores columns and layout for an accordion', () => {
    const { container } = render(Faq, { items: ITEMS, columns: 3, layout: 'side-by-side' });
    const root = required(container, '.cinder-faq');
    expect(root.hasAttribute('data-cinder-columns')).toBe(false);
    expect(root.hasAttribute('data-cinder-layout')).toBe(false);
  });
});

describe('Faq items', () => {
  test('keeps the first of two items that share an id instead of throwing', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(Faq, {
        items: [...ITEMS, { id: 'trial', question: 'Repeated?', answer: 'Dropped.' }],
        presentation: 'list',
      });
      expect(container.querySelectorAll('li')).toHaveLength(3);
      expect(container.textContent).not.toContain('Repeated?');
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Duplicate item ids'));
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('renders nothing for an untyped non-array of items', () => {
    const { container } = render(Faq, {
      items: undefined as never,
      presentation: 'list',
    });
    expect(container.querySelectorAll('li')).toHaveLength(0);
  });

  test('forwards rest attributes and a custom class to the root', () => {
    const { container } = render(Faq, { items: ITEMS, class: 'mine', 'data-testid': 'faq' });
    const root = required(container, '[data-testid="faq"]');
    expect(root.classList.contains('cinder-faq')).toBe(true);
    expect(root.classList.contains('mine')).toBe(true);
  });
});

describe('Faq side-by-side baseline', () => {
  test('the question takes the answer line height in the two-column layout', async () => {
    const css = await Bun.file(new URL('./faq.css', import.meta.url)).text();
    const start = css.indexOf(
      ".cinder-faq[data-cinder-layout='side-by-side'] .cinder-faq__question {",
    );
    expect(start).toBeGreaterThan(-1);
    expect(css.slice(start, css.indexOf('}', start))).toContain(
      'line-height: var(--cinder-leading-relaxed);',
    );
  });
});
