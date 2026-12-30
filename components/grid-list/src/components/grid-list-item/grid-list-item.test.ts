/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent } = await import('@testing-library/svelte');
const { default: GridListItem } = await import('./grid-list-item.svelte');
const { default: GridListSelectableFixture } =
  await import('../../test/fixtures/grid-list-selectable.fixture.svelte');
const { createRawSnippet } = await import('svelte');

function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
  }));
}

function rawSnippet(html: string) {
  return createRawSnippet(() => ({
    render: () => html,
  }));
}

describe('GridListItem', () => {
  test('renders an <li> with class cinder-grid-list__item', () => {
    const { container } = render(GridListItem, { props: {} });
    const item = container.querySelector('li.cinder-grid-list__item');
    expect(item).not.toBeNull();
  });

  test('all five snippets render in DOM order', () => {
    const { container } = render(GridListItem, {
      props: {
        image: textSnippet('IMG'),
        title: textSnippet('TITLE'),
        subtitle: textSnippet('SUBTITLE'),
        meta: textSnippet('META'),
        actions: textSnippet('ACTIONS'),
      },
    });
    const li = requiredInstance(container.querySelector('li.cinder-grid-list__item'), HTMLElement);
    const text = li.textContent ?? '';
    expect(text.indexOf('IMG')).toBeLessThan(text.indexOf('TITLE'));
    expect(text.indexOf('TITLE')).toBeLessThan(text.indexOf('SUBTITLE'));
    expect(text.indexOf('SUBTITLE')).toBeLessThan(text.indexOf('META'));
    expect(text.indexOf('META')).toBeLessThan(text.indexOf('ACTIONS'));

    expect(li.querySelector('.cinder-grid-list__image')).not.toBeNull();
    expect(li.querySelector('.cinder-grid-list__title')).not.toBeNull();
    expect(li.querySelector('.cinder-grid-list__subtitle')).not.toBeNull();
    expect(li.querySelector('.cinder-grid-list__meta')).not.toBeNull();
    expect(li.querySelector('.cinder-grid-list__actions')).not.toBeNull();
  });

  test('href + title produces a stretched-link anchor wrapping the title', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
        title: textSnippet('Jane'),
      },
    });
    const anchor = container.querySelector('.cinder-grid-list__title a.cinder-grid-list__link');
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute('href')).toMatch(/\/people\/jane$/);
    expect(anchor?.textContent).toContain('Jane');
  });

  for (const [current, expected] of [
    [true, 'true'],
    ['page', 'page'],
    [false, null],
    [undefined, null],
  ] as const) {
    test(`current=${current} puts aria-current=${expected} on the link and marks the card`, () => {
      const { container } = render(GridListItem, {
        props: { href: '/people/jane', title: textSnippet('Jane'), current },
      });
      const anchor = container.querySelector('a.cinder-grid-list__link');
      expect(anchor?.getAttribute('aria-current')).toBe(expected);
      const item = container.querySelector('li');
      expect(item?.hasAttribute('data-cinder-current')).toBe(expected !== null);
      expect(item?.hasAttribute('aria-current')).toBe(false);
      expect(container.querySelector('input')).toBeNull();
    });
  }

  test('an item with no link is never marked current', () => {
    const { container } = render(GridListItem, {
      props: {
        title: textSnippet('Jane'),
        current: true,
      } as unknown as import('./grid-list-item.types.ts').GridListItemProps,
    });
    expect(container.querySelector('[data-cinder-current], [aria-current]')).toBeNull();
  });

  test('no href → no anchor, title still renders', () => {
    const { container } = render(GridListItem, {
      props: { title: textSnippet('Jane') },
    });
    expect(container.querySelector('a.cinder-grid-list__link')).toBeNull();
    expect(container.querySelector('.cinder-grid-list__title')?.textContent).toContain('Jane');
  });

  test('href without title renders no anchor (runtime defensive guard)', () => {
    // The type system now rejects href without title at compile time.
    // This test exercises the runtime defensive behavior for JS callers that
    // bypass TypeScript — the component must not render an inaccessible anchor.
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
      } as unknown as import('./grid-list-item.types.ts').GridListItemProps,
    });
    expect(container.querySelector('a.cinder-grid-list__link')).toBeNull();
  });

  test('renders actions in the documented wrapper', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
        title: textSnippet('Jane'),
        actions: rawSnippet('<button data-testid="probe">Edit</button>'),
      },
    });
    const button = container.querySelector('[data-testid="probe"]');
    expect(button).not.toBeNull();
    expect(button?.closest('.cinder-grid-list__actions')).not.toBeNull();
  });

  test('target and rel forwarded to the anchor', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
        title: textSnippet('Jane'),
        target: '_self',
        rel: 'external',
      },
    });
    const anchor = container.querySelector('a.cinder-grid-list__link');
    expect(anchor?.getAttribute('target')).toBe('_self');
    expect(anchor?.getAttribute('rel')).toContain('external');
  });

  test('target="_blank" auto-composes rel="noopener noreferrer"', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
        title: textSnippet('Jane'),
        target: '_blank',
      },
    });
    const anchor = container.querySelector('a.cinder-grid-list__link');
    const relTokens = (anchor?.getAttribute('rel') ?? '').split(/\s+/);
    expect(relTokens).toContain('noopener');
    expect(relTokens).toContain('noreferrer');
  });

  test('target="_blank" preserves consumer-supplied rel tokens', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
        title: textSnippet('Jane'),
        target: '_blank',
        rel: 'external',
      },
    });
    const anchor = container.querySelector('a.cinder-grid-list__link');
    const relTokens = (anchor?.getAttribute('rel') ?? '').split(/\s+/);
    expect(relTokens).toContain('external');
    expect(relTokens).toContain('noopener');
    expect(relTokens).toContain('noreferrer');
    // no duplicates
    expect(new Set(relTokens).size).toBe(relTokens.length);
  });

  test('target is normalized case-insensitively for _blank safety', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
        title: textSnippet('Jane'),
        target: '_Blank',
      },
    });
    const anchor = container.querySelector('a.cinder-grid-list__link');
    const relTokens = (anchor?.getAttribute('rel') ?? '').split(/\s+/);
    expect(relTokens).toContain('noopener');
    expect(relTokens).toContain('noreferrer');
  });

  test('escape attribute renders inside a non-actions wrapper', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
        title: textSnippet('Jane'),
        meta: rawSnippet('<a href="/x" data-cinder-stretched-link-escape>profile</a>'),
      },
    });
    const escapee = container.querySelector('[data-cinder-stretched-link-escape]');
    expect(escapee).not.toBeNull();
    expect(escapee?.closest('.cinder-grid-list__meta')).not.toBeNull();
  });

  test('class prop is merged', () => {
    const { container } = render(GridListItem, {
      props: { class: 'my-custom-class' },
    });
    const li = container.querySelector('li');
    expect(li?.getAttribute('class')).toContain('cinder-grid-list__item');
    expect(li?.getAttribute('class')).toContain('my-custom-class');
  });

  test('optional snippet wrappers are absent when snippets not provided', () => {
    const { container } = render(GridListItem, { props: {} });
    const li = requiredInstance(container.querySelector('li.cinder-grid-list__item'), HTMLElement);
    expect(li.querySelector('.cinder-grid-list__image')).toBeNull();
    expect(li.querySelector('.cinder-grid-list__title')).toBeNull();
    expect(li.querySelector('.cinder-grid-list__subtitle')).toBeNull();
    expect(li.querySelector('.cinder-grid-list__meta')).toBeNull();
    expect(li.querySelector('.cinder-grid-list__actions')).toBeNull();
  });

  test('non-_blank target does not inject security tokens', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/people/jane',
        title: textSnippet('Jane'),
        target: '_self',
        rel: 'external',
      },
    });
    const anchor = container.querySelector('a.cinder-grid-list__link');
    const relTokens = (anchor?.getAttribute('rel') ?? '').split(/\s+/);
    expect(relTokens).not.toContain('noopener');
    expect(relTokens).not.toContain('noreferrer');
  });

  // ── Type-level regression tests ────────────────────────────────────────────
  // These blocks assert compile-time rejections for the two high-severity
  // defects: (1) href without title must be a type error in GridListItemLinked,
  // and (2) onclick/role/tabindex must not be accepted by GridListItemBase.

  test('type: GridListItemLinked requires title when href is set', () => {
    // href without title must not satisfy GridListItemProps.
    // GridListItemLinked requires title: Snippet; GridListItemStatic forbids href.
    // @ts-expect-error href without title must be a type error — GridListItemLinked requires title: Snippet
    const missingTitle: import('./grid-list-item.types.ts').GridListItemProps = {
      href: '/people/jane',
    };
    void missingTitle;
    expect(true).toBe(true);
  });

  test('type: onclick is not accepted on GridListItemProps', () => {
    const withOnClick: import('./grid-list-item.types.ts').GridListItemProps = {
      // @ts-expect-error onclick is stripped from GridListItemBase — must be a type error
      onclick: () => {},
    };
    void withOnClick;
    expect(true).toBe(true);
  });

  test('type: role is not accepted on GridListItemProps', () => {
    const withRole: import('./grid-list-item.types.ts').GridListItemProps = {
      // @ts-expect-error role is stripped from GridListItemBase — must be a type error
      role: 'button',
    };
    void withRole;
    expect(true).toBe(true);
  });

  test('type: tabindex is not accepted on GridListItemProps', () => {
    const withTabIndex: import('./grid-list-item.types.ts').GridListItemProps = {
      // @ts-expect-error tabindex is stripped from GridListItemBase — must be a type error
      tabindex: 0,
    };
    void withTabIndex;
    expect(true).toBe(true);
  });
});

describe('GridListItem highlight', () => {
  test('highlighted sets data-cinder-highlighted on the <li>', () => {
    const { container } = render(GridListItem, {
      props: { highlighted: true, title: textSnippet('Sunrise') },
    });
    expect(container.querySelector('li')?.hasAttribute('data-cinder-highlighted')).toBe(true);
  });

  test('an item without highlighted renders no attribute', () => {
    const { container } = render(GridListItem, { props: { title: textSnippet('Sunrise') } });
    expect(container.querySelector('li')?.hasAttribute('data-cinder-highlighted')).toBe(false);
  });

  test('a highlighted item can also be selected, and keeps both attributes', () => {
    const { container } = render(GridListItem, {
      props: { highlighted: true, selectable: true, selected: true, title: textSnippet('Sunrise') },
    });
    const item = container.querySelector('li');
    expect(item?.hasAttribute('data-cinder-highlighted')).toBe(true);
    expect(item?.hasAttribute('data-cinder-selected')).toBe(true);
  });
});

describe('GridListItem media bleed', () => {
  test('mediaBleed sets data-cinder-media-bleed on the <li> and keeps the image inside it', () => {
    const { container } = render(GridListItem, {
      props: { mediaBleed: true, image: textSnippet('IMG'), title: textSnippet('Sunrise') },
    });
    const item = requiredInstance(container.querySelector('li'), HTMLElement);
    expect(item.hasAttribute('data-cinder-media-bleed')).toBe(true);
    expect(item.querySelector(':scope > .cinder-grid-list__image')).not.toBeNull();
  });

  test('an item without mediaBleed renders no attribute', () => {
    const { container } = render(GridListItem, { props: { image: textSnippet('IMG') } });
    expect(container.querySelector('li')?.hasAttribute('data-cinder-media-bleed')).toBe(false);
  });
});

describe('GridListItem subtitle clamp', () => {
  function subtitleOf(container: HTMLElement): HTMLElement {
    return requiredInstance(container.querySelector('.cinder-grid-list__subtitle'), HTMLElement);
  }

  test('subtitleLines sets the attribute and the custom property on the subtitle wrapper', () => {
    const { container } = render(GridListItem, {
      props: { subtitleLines: 2, subtitle: textSnippet('Uploaded three days ago') },
    });
    const subtitle = subtitleOf(container);
    expect(subtitle.getAttribute('data-cinder-subtitle-lines')).toBe('2');
    expect(subtitle.style.getPropertyValue('--cinder-grid-list-subtitle-lines')).toBe('2');
    expect(subtitle.textContent).toContain('Uploaded three days ago');
  });

  test('with subtitleLines unset neither the attribute nor the property renders', () => {
    const { container } = render(GridListItem, {
      props: { subtitle: textSnippet('1,204 views') },
    });
    const subtitle = subtitleOf(container);
    expect(subtitle.hasAttribute('data-cinder-subtitle-lines')).toBe(false);
    expect(subtitle.style.getPropertyValue('--cinder-grid-list-subtitle-lines')).toBe('');
  });

  test('subtitleTooltip draws one native tooltip on the <li>, over a linked card too', () => {
    const { container } = render(GridListItem, {
      props: {
        href: '/videos/harbor',
        title: textSnippet('Harbor at dusk'),
        subtitle: textSnippet('Uploaded three days ago by the harbor team'),
        subtitleLines: 1,
        subtitleTooltip: 'Uploaded three days ago by the harbor team, for the spring showcase',
      },
    });
    const item = requiredInstance(container.querySelector('li'), HTMLElement);
    expect(item.getAttribute('title')).toBe(
      'Uploaded three days ago by the harbor team, for the spring showcase',
    );
    // The link's cover lies over the subtitle, so neither the subtitle nor the link carries one.
    expect(subtitleOf(container).hasAttribute('title')).toBe(false);
    expect(container.querySelector('a.cinder-grid-list__link')?.hasAttribute('title')).toBe(false);
  });

  test('an unclamped subtitle with no subtitleTooltip leaves the <li> without a title', () => {
    const { container } = render(GridListItem, {
      props: { subtitle: textSnippet('1,204 views') },
    });
    expect(container.querySelector('li')?.hasAttribute('title')).toBe(false);
  });

  test('a clamped subtitle with no subtitleTooltip puts its whole text in the <li> tooltip', () => {
    const { container } = render(GridListItem, {
      props: {
        subtitle: textSnippet('1,204 views, uploaded by the harbor team'),
        subtitleLines: 1,
      },
    });
    expect(container.querySelector('li')?.getAttribute('title')).toBe(
      '1,204 views, uploaded by the harbor team',
    );
  });
});

describe('GridListItem selection', () => {
  function checkboxOf(container: HTMLElement, index = 0): HTMLInputElement {
    const boxes = container.querySelectorAll('input[type="checkbox"]');
    return requiredInstance(boxes[index], HTMLInputElement);
  }

  test('an item that is not selectable renders no checkbox and no selected attribute', () => {
    const { container } = render(GridListItem, {
      props: { title: textSnippet('Sunrise'), selected: true },
    });
    expect(container.querySelector('input')).toBeNull();
    expect(container.querySelector('.cinder-grid-list__select')).toBeNull();
    expect(container.querySelector('li')?.hasAttribute('data-cinder-selected')).toBe(false);
  });

  test('toggling the checkbox writes the bound selected state and calls onSelectedChange', async () => {
    const changes: boolean[] = [];
    const { container, getByTestId } = render(GridListSelectableFixture, {
      props: { onFirstChange: (selected: boolean) => changes.push(selected) },
    });
    expect(getByTestId('first').textContent).toBe('false');

    await fireEvent.click(checkboxOf(container));
    expect(getByTestId('first').textContent).toBe('true');
    expect(getByTestId('second').textContent).toBe('false');
    expect(changes).toEqual([true]);

    await fireEvent.click(checkboxOf(container));
    expect(getByTestId('first').textContent).toBe('false');
    expect(changes).toEqual([true, false]);
  });

  test('the checkbox is named "Select" and the title, and the link keeps the title alone', () => {
    const { getByRole } = render(GridListItem, {
      props: {
        selectable: true,
        href: '/photos/sunrise',
        title: textSnippet('Sunrise over the harbor'),
      },
    });
    // Both names are computed: the box and the stretched link are not announced the same.
    expect(getByRole('checkbox', { name: 'Select Sunrise over the harbor' })).toBeTruthy();
    expect(getByRole('link', { name: 'Sunrise over the harbor' })).toBeTruthy();
  });

  test('selectLabel replaces the word "Select" in the checkbox name', () => {
    const { getByRole } = render(GridListItem, {
      props: { selectable: true, selectLabel: 'Choisir', title: textSnippet('Lever du soleil') },
    });
    expect(getByRole('checkbox', { name: 'Choisir Lever du soleil' })).toBeTruthy();
  });

  test('the "Select" word is visually hidden and sits outside the title wrapper', () => {
    const { container } = render(GridListItem, {
      props: { selectable: true, title: textSnippet('Sunrise') },
    });
    const word = requiredInstance(
      container.querySelector('.cinder-grid-list__select .cinder-sr-only'),
      HTMLElement,
    );
    expect(word.textContent).toBe('Select');
    expect(container.querySelector('.cinder-grid-list__title')?.contains(word)).toBe(false);
  });

  test('a selected item sets data-cinder-selected on its <li>', async () => {
    const { container } = render(GridListItem, {
      props: { selectable: true, title: textSnippet('Sunrise') },
    });
    const item = requiredInstance(container.querySelector('li'), HTMLElement);
    expect(item.hasAttribute('data-cinder-selected')).toBe(false);
    await fireEvent.click(checkboxOf(container));
    expect(item.hasAttribute('data-cinder-selected')).toBe(true);
    await fireEvent.click(checkboxOf(container));
    expect(item.hasAttribute('data-cinder-selected')).toBe(false);
  });

  test('on a linked item the checkbox wrapper escapes the stretched link and toggles without navigating', async () => {
    const { container, getByTestId } = render(GridListSelectableFixture, {
      props: { href: '/photos/sunrise' },
    });
    const wrapper = requiredInstance(
      checkboxOf(container).closest('.cinder-grid-list__select'),
      HTMLElement,
    );
    expect(wrapper.hasAttribute('data-cinder-stretched-link-escape')).toBe(true);
    expect(container.querySelector('a.cinder-grid-list__link')?.contains(wrapper)).toBe(false);

    await fireEvent.click(checkboxOf(container));
    expect(getByTestId('first').textContent).toBe('true');
  });

  test('GridList sets data-cinder-selecting while any item is selected', async () => {
    const { container } = render(GridListSelectableFixture);
    const list = requiredInstance(container.querySelector('ul.cinder-grid-list'), HTMLElement);
    expect(list.hasAttribute('data-cinder-selecting')).toBe(false);

    await fireEvent.click(checkboxOf(container, 0));
    expect(list.hasAttribute('data-cinder-selecting')).toBe(true);

    await fireEvent.click(checkboxOf(container, 1));
    await fireEvent.click(checkboxOf(container, 0));
    expect(list.hasAttribute('data-cinder-selecting')).toBe(true);

    await fireEvent.click(checkboxOf(container, 1));
    expect(list.hasAttribute('data-cinder-selecting')).toBe(false);
  });
});
