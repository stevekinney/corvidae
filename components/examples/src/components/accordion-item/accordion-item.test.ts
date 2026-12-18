/// <reference lib="dom" />
import { describe, expect, spyOn, test } from 'bun:test';
import type { Snippet } from 'svelte';
import { createRawSnippet, mount, unmount } from 'svelte';

import { readComponentVariables } from '@lostgradient/component-tooling/scripts/lib/metadata-files.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

import type { AccordionItemProps } from '@lostgradient/accordion/components/accordion-item/accordion-item.types.ts';

setupHappyDom();

const { render, fireEvent, within } = await import('@testing-library/svelte');
const { default: Accordion } =
  await import('@lostgradient/accordion/components/accordion/accordion.svelte');
const { default: Badge } = await import('@lostgradient/badge/components/badge/badge.svelte');
const { default: AccordionItem } =
  await import('@lostgradient/accordion/components/accordion-item/accordion-item.svelte');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
    setup: () => {},
  }));
}

function itemsSnippet(...items: AccordionItemProps[]) {
  return createRawSnippet(() => ({
    render: () => '<div class="item-wrapper"></div>',
    setup: (node: Element) => {
      const instances = items.map((props) => mount(AccordionItem, { target: node, props }));
      return () => {
        for (const instance of instances) unmount(instance);
      };
    },
  }));
}

function renderItem(options: {
  id: string;
  title: string;
  meta?: Snippet;
  content?: string;
  disabled?: boolean;
  style?: string;
  expandedIds?: string[];
  multiple?: boolean;
  onExpandedChange?: (ids: string[]) => void;
}) {
  const {
    id,
    title,
    meta,
    content = 'Panel content',
    disabled = false,
    style,
    expandedIds: initialIds = [],
    multiple = false,
    onExpandedChange,
  } = options;

  let expandedIds = [...initialIds];

  return render(Accordion, {
    props: {
      multiple,
      get expandedIds() {
        return expandedIds;
      },
      set expandedIds(value: string[]) {
        expandedIds = value;
        onExpandedChange?.(value);
      },
      children: itemsSnippet({
        id,
        title,
        ...(meta ? { meta } : {}),
        disabled,
        ...(style ? { style } : {}),
        children: textSnippet(content),
      }),
    },
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('throws if rendered outside an Accordion', () => {
  // No Accordion context set — the required context getter throws.
  expect(() => {
    render(AccordionItem, {
      props: {
        id: 'item-1',
        title: 'Test',
        children: createRawSnippet(() => ({
          render: () => '<span>content</span>',
          setup: () => {},
        })),
      },
    });
  }).toThrow(/missing_context/);
});

describe('AccordionItem', () => {
  test('the default level 3 heading contains a named button that toggles its panel', async () => {
    const { getByRole, queryByText } = render(Accordion, {
      props: {
        expandedIds: [],
        children: itemsSnippet({
          id: 'overview',
          title: 'Overview',
          children: textSnippet('Details'),
        }),
      },
    });

    const heading = getByRole('heading', { level: 3, name: 'Overview' });
    expect(heading.localName).toBe('h3');
    const button = within(heading).getByRole('button', { name: 'Overview' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(queryByText('Details')).toBeNull();

    await fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(queryByText('Details')).not.toBeNull();

    await fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(queryByText('Details')).toBeNull();
  });

  test('an item can override the group heading level independently of its sibling', () => {
    const { getByRole, getByText } = render(Accordion, {
      props: {
        headingLevel: 4,
        multiple: true,
        expandedIds: ['inherited', 'overridden'],
        children: itemsSnippet(
          {
            id: 'overridden',
            title: 'Overridden',
            headingLevel: 5,
            children: textSnippet('Override panel'),
          },
          { id: 'inherited', title: 'Inherited', children: textSnippet('Inherited panel') },
        ),
      },
    });

    const inheritedHeading = getByRole('heading', { level: 4, name: 'Inherited' });
    const overriddenHeading = getByRole('heading', { level: 5, name: 'Overridden' });
    expect(inheritedHeading.localName).toBe('h4');
    expect(overriddenHeading.localName).toBe('h5');

    const inheritedButton = within(inheritedHeading).getByRole('button', { name: 'Inherited' });
    const overriddenButton = within(overriddenHeading).getByRole('button', { name: 'Overridden' });
    const inheritedPanel = getByText('Inherited panel').closest('.cinder-accordion-item__panel');
    const overriddenPanel = getByText('Override panel').closest('.cinder-accordion-item__panel');
    if (!inheritedPanel?.id || !overriddenPanel?.id) {
      throw new Error('Both accordion panels must have IDs');
    }
    expect(inheritedButton.getAttribute('aria-controls')).toBe(inheritedPanel.id);
    expect(overriddenButton.getAttribute('aria-controls')).toBe(overriddenPanel.id);
  });

  test('header button has aria-expanded="false" and a stable panel reference when id is not in expandedIds', () => {
    const { container } = renderItem({
      id: 'item-a',
      title: 'Item A',
      expandedIds: [],
    });

    const button = container.querySelector('.cinder-accordion-item__trigger');
    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(button?.getAttribute('aria-controls')).toBeTruthy();
  });

  test('header button has aria-expanded="true" when id is in expandedIds', () => {
    const { container } = renderItem({
      id: 'item-b',
      title: 'Item B',
      expandedIds: ['item-b'],
    });

    const button = container.querySelector('.cinder-accordion-item__trigger');
    expect(button?.getAttribute('aria-expanded')).toBe('true');
  });

  test('panel content renders when item is expanded', () => {
    const { container } = renderItem({
      id: 'item-c',
      title: 'Item C',
      content: 'Hello from panel',
      expandedIds: ['item-c'],
    });

    const panel = container.querySelector('.cinder-accordion-item__panel');
    expect(panel).not.toBeNull();
    expect(panel?.textContent).toContain('Hello from panel');
  });

  test('panel shell is hidden and content is absent when item is not expanded', () => {
    const { container } = renderItem({
      id: 'item-d',
      title: 'Item D',
      content: 'Should not appear',
      expandedIds: [],
    });

    expect(container.querySelector('.cinder-accordion-item__panel')?.hasAttribute('hidden')).toBe(
      true,
    );
    expect(container.textContent).not.toContain('Should not appear');
  });

  test('clicking the header button toggles expanded state', async () => {
    const changes: string[][] = [];

    const { container } = renderItem({
      id: 'item-e',
      title: 'Item E',
      expandedIds: [],
      onExpandedChange: (ids) => changes.push([...ids]),
    });

    const button = requiredInstance(
      container.querySelector('.cinder-accordion-item__trigger'),
      HTMLButtonElement,
    );
    expect(button).not.toBeNull();

    // Initially collapsed — click to open
    await fireEvent.click(button);
    expect(changes.at(-1)).toContain('item-e');
  });

  test('disabled item button has the disabled attribute', () => {
    const { container } = renderItem({
      id: 'item-f',
      title: 'Item F',
      disabled: true,
    });

    const button = requiredInstance(
      container.querySelector('.cinder-accordion-item__trigger'),
      HTMLButtonElement,
    );
    expect(button?.disabled).toBe(true);
  });

  test('disabled item button does not have aria-disabled (native disabled is sufficient)', () => {
    const { container } = renderItem({
      id: 'item-g',
      title: 'Item G',
      disabled: true,
    });

    const button = container.querySelector('.cinder-accordion-item__trigger');
    // The native `disabled` attribute is authoritative for <button>. Adding aria-disabled
    // alongside it causes double-announcement in some screen readers.
    expect(button?.hasAttribute('aria-disabled')).toBe(false);
  });

  test('header button aria-controls points to the panel id', () => {
    const { container } = renderItem({
      id: 'my-item',
      title: 'My Item',
      expandedIds: ['my-item'],
    });

    const button = container.querySelector('.cinder-accordion-item__trigger');
    const panel = container.querySelector('.cinder-accordion-item__panel');

    expect(button?.getAttribute('aria-controls')).toBe(panel?.id);
    expect(panel?.id).toBeTruthy();
  });

  test('panel id matches the aria-controls reference on the header button', () => {
    const { container } = renderItem({
      id: 'linked-item',
      title: 'Linked Item',
      expandedIds: ['linked-item'],
    });

    const button = container.querySelector('.cinder-accordion-item__trigger');
    const panel = container.querySelector('.cinder-accordion-item__panel');

    // The panel does not carry role="region" or aria-labelledby — per WAI-ARIA APG,
    // role="region" on every accordion panel pollutes the landmark list. The panel id
    // is sufficient for the aria-controls reference on the trigger button.
    expect(button?.id).toBeTruthy();
    expect(panel?.id).toBeTruthy();
    expect(button?.getAttribute('aria-controls')).toBe(panel?.id);
    expect(panel?.hasAttribute('aria-labelledby')).toBe(false);
  });

  test('duplicate item ids in separate accordions do not duplicate DOM ids', () => {
    const first = renderItem({
      id: 'shared-item',
      title: 'Shared item',
      expandedIds: ['shared-item'],
    });
    const second = renderItem({
      id: 'shared-item',
      title: 'Shared item',
      expandedIds: ['shared-item'],
    });

    const firstButton = first.container.querySelector('.cinder-accordion-item__trigger');
    const secondButton = second.container.querySelector('.cinder-accordion-item__trigger');
    const firstPanel = first.container.querySelector('.cinder-accordion-item__panel');
    const secondPanel = second.container.querySelector('.cinder-accordion-item__panel');

    expect(firstButton?.id).toBeTruthy();
    expect(secondButton?.id).toBeTruthy();
    expect(firstPanel?.id).toBeTruthy();
    expect(secondPanel?.id).toBeTruthy();
    expect(firstButton?.id).not.toBe(secondButton?.id);
    expect(firstPanel?.id).not.toBe(secondPanel?.id);
    expect(firstButton?.getAttribute('aria-controls')).toBe(firstPanel?.id);
    expect(secondButton?.getAttribute('aria-controls')).toBe(secondPanel?.id);
  });

  test('duplicate collapsed item ids still reference unique hidden panel shells', () => {
    const first = renderItem({
      id: 'shared-item',
      title: 'Shared item',
      expandedIds: [],
    });
    const second = renderItem({
      id: 'shared-item',
      title: 'Shared item',
      expandedIds: [],
    });

    const firstButton = first.container.querySelector('.cinder-accordion-item__trigger');
    const secondButton = second.container.querySelector('.cinder-accordion-item__trigger');
    const firstPanel = first.container.querySelector('.cinder-accordion-item__panel');
    const secondPanel = second.container.querySelector('.cinder-accordion-item__panel');

    expect(firstPanel?.hasAttribute('hidden')).toBe(true);
    expect(secondPanel?.hasAttribute('hidden')).toBe(true);
    expect(firstPanel?.id).not.toBe(secondPanel?.id);
    expect(firstButton?.getAttribute('aria-controls')).toBe(firstPanel?.id);
    expect(secondButton?.getAttribute('aria-controls')).toBe(secondPanel?.id);
  });

  test('title text is rendered inside the trigger button', () => {
    const { getByRole } = renderItem({
      id: 'titled-item',
      title: 'Visible Title Text',
    });

    const button = getByRole('button', { name: /^Visible Title Text$/ });
    expect(button.querySelector('.cinder-accordion-item__meta')).toBeNull();
  });

  test('badges contribute to the trigger name in order without a warning', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { getByRole } = renderItem({
        id: 'notebook',
        title: 'Notebook',
        meta: createRawSnippet(() => ({
          render: () => '<span></span>',
          setup: (target) => {
            const status = mount(Badge, { target, props: { children: textSnippet('testing') } });
            const count = mount(Badge, { target, props: { children: textSnippet('7 firsthand') } });
            return () => {
              unmount(status);
              unmount(count);
            };
          },
        })),
      });

      expect(getByRole('button', { name: /^Notebook testing 7 firsthand$/ })).toBeTruthy();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test.each(['<button type="button">Edit</button>', '<a href="/edit">Edit</a>'])(
    'warns when metadata renders %s',
    (markup) => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        renderItem({
          id: 'interactive-meta',
          title: 'Notebook',
          meta: createRawSnippet(() => ({ render: () => markup })),
        });
        expect(warn).toHaveBeenCalledWith(
          'AccordionItem meta must not contain interactive content.',
          'Keep interactive actions outside the trigger.',
        );
      } finally {
        warn.mockRestore();
      }
    },
  );

  test('style prop is forwarded to the item root for public CSS variable hooks', () => {
    const { container } = renderItem({
      id: 'styled-item',
      title: 'Styled item',
      style: '--cinder-accordion-item-trigger-padding-block: var(--cinder-space-2);',
    });

    const item = container.querySelector('.cinder-accordion-item');
    expect(item?.getAttribute('style')).toContain('--cinder-accordion-item-trigger-padding-block');
  });

  // §Interactive a11y matrix — Enter/Space key events
  // NOTE: happy-dom does not synthesize a click event from keydown on <button>, so we
  // cannot assert that the expanded state changes here. Instead we verify that:
  //   1. The keydown event fires without throwing.
  //   2. The element has the correct role and ARIA attributes before the keydown —
  //      confirming the button is semantically correct so real browsers will handle it.

  test('Enter key on trigger button fires without error; button has correct role and aria', async () => {
    const { container } = renderItem({
      id: 'enter-item',
      title: 'Enter Item',
      expandedIds: [],
    });

    const button = requiredInstance(
      container.querySelector('.cinder-accordion-item__trigger'),
      HTMLButtonElement,
    );
    expect(button).not.toBeNull();
    expect(button.getAttribute('role') ?? button.tagName.toLowerCase()).toMatch(/button/i);
    expect(button.getAttribute('aria-expanded')).toBe('false');

    // Should not throw.
    await fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' });
  });

  test('Space key on trigger button fires without error; button has correct role and aria', async () => {
    const { container } = renderItem({
      id: 'space-item',
      title: 'Space Item',
      expandedIds: [],
    });

    const button = requiredInstance(
      container.querySelector('.cinder-accordion-item__trigger'),
      HTMLButtonElement,
    );
    expect(button).not.toBeNull();
    expect(button.getAttribute('role') ?? button.tagName.toLowerCase()).toMatch(/button/i);
    expect(button.getAttribute('aria-expanded')).toBe('false');

    // Should not throw.
    await fireEvent.keyDown(button, { key: ' ', code: 'Space' });
  });

  test('public CSS variables cover dense inspector trigger and panel subparts', async () => {
    expect(readComponentVariables('accordion-item')).toEqual([
      '--cinder-accordion-item-panel-font-size',
      '--cinder-accordion-item-panel-inner-padding-block-end',
      '--cinder-accordion-item-panel-inner-padding-block-start',
      '--cinder-accordion-item-panel-inner-padding-inline',
      '--cinder-accordion-item-panel-line-height',
      '--cinder-accordion-item-trigger-font-size',
      '--cinder-accordion-item-trigger-font-weight',
      '--cinder-accordion-item-trigger-gap',
      '--cinder-accordion-item-trigger-padding-block',
      '--cinder-accordion-item-trigger-padding-inline',
    ]);

    const css = await Bun.file(
      new URL(
        '../../../../accordion/src/components/accordion-item/accordion-item.css',
        import.meta.url,
      ),
    ).text();
    const tokenCss = await Bun.file(
      new URL(import.meta.resolve('@lostgradient/tokens/tokens-base.css')),
    ).text();
    // Declared on `:root` like every other public token. These aliases were briefly
    // deferred out of `:root` so a scoped ancestor override could reach them, but that
    // broke the check that every `public: true` token is declared
    // in the shipped CSS, and failed the 0.25.1 release. Deferring them again requires
    // the registry to first express "public but not root-declared"; see
    // DEFERRED_COMPONENT_ALIAS_FAMILIES in scripts/tokens/generate.ts.
    expect(tokenCss).toContain('--cinder-accordion-item-trigger-gap:');
    expect(css).toContain('gap: var(--cinder-accordion-item-trigger-gap,');
    expect(css).toContain('var(--cinder-accordion-item-trigger-padding-block,');
    expect(css).toContain('font-size: var(--cinder-accordion-item-trigger-font-size,');
    expect(css).not.toContain('--cinder-accordion-item-trigger-font-weight:');
    expect(css).toContain(
      'font-weight: var(--cinder-accordion-item-trigger-font-weight, var(--cinder-font-semibold))',
    );
    expect(css).toContain('--cinder-accordion-item-panel-inner-padding-block-start,');
    expect(css).toContain('font-size: var(--cinder-accordion-item-panel-font-size,');
  });
});

describe('AccordionItem focus treatment inside the accordion clip', () => {
  test('the focus outline is drawn inside the trigger, so nothing reaches past overflow: clip', async () => {
    const css = await Bun.file(
      new URL(
        '../../../../accordion/src/components/accordion-item/accordion-item.css',
        import.meta.url,
      ),
    ).text();
    const start = css.indexOf('.cinder-accordion-item__trigger:focus-visible {');
    const block = css.slice(start, css.indexOf('}', start));
    expect(block).toContain('outline-offset: calc(var(--cinder-ring-width) * -1)');
    expect(block).toContain('box-shadow: inset');
  });

  // Loupe audit round three: a caller compacting the public padding variables got a 36px header on
  // a phone, under the 44px touch target.
  test('a touch screen keeps a full-height header row however tightly the caller compacts it', async () => {
    const css = await Bun.file(
      new URL(
        '../../../../accordion/src/components/accordion-item/accordion-item.css',
        import.meta.url,
      ),
    ).text();
    expect(css).toMatch(
      /@media \(any-pointer: coarse\) \{\s*\.cinder-accordion-item__trigger \{\s*min-block-size: var\(--cinder-touch-target-min\);/,
    );
  });
});

describe('AccordionItem trigger chips', () => {
  test('a neutral chip in the trigger takes a fill a step off the raised header', async () => {
    const css = await Bun.file(
      new URL(
        '../../../../accordion/src/components/accordion-item/accordion-item.css',
        import.meta.url,
      ),
    ).text();
    expect(css).toMatch(
      /__meta \.cinder-badge\[data-cinder-variant='neutral'\],\s*\.cinder-accordion-item__meta \.cinder-badge\[data-cinder-variant='info'\] \{\s*background: color-mix\(in oklab, var\(--cinder-surface-raised\), var\(--cinder-text-default\) 14%\);/,
    );
  });
});
