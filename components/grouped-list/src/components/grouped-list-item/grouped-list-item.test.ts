/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet, flushSync, tick } from 'svelte';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: GroupedListItem } = await import('./grouped-list-item.svelte');

const text = (value: string) => createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

const populatedTrailingRow =
  '.cinder-grouped-list-item:where( :has(> .cinder-grouped-list-item__content > .cinder-grouped-list-item__trailing:not(:empty)) )';

describe('GroupedListItem', () => {
  test('an empty trailing slot takes no space and does not select the trailing layout', () => {
    const css = readFileSync(new URL('./grouped-list-item.css', import.meta.url), 'utf8');
    expect(declarationsFor(css, '.cinder-grouped-list-item__trailing:empty').get('display')).toBe(
      'none',
    );
    expect(declarationsFor(css, populatedTrailingRow).get('container')).toBe(
      'cinder-grouped-list-item / inline-size',
    );
    const subtitle = declarationsFor(
      css,
      `${populatedTrailingRow} .cinder-grouped-list-item__subtitle`,
    );
    expect(subtitle.get('flex')).toBe('1 0 100%');
    expect(subtitle.get('order')).toBe('1');
  });

  test('renders the title and subtitle, and no optional slot that is absent', () => {
    const { container } = render(GroupedListItem, {
      props: { title: text('Home'), subtitle: text('On') },
    });
    expect(container.querySelector('.cinder-grouped-list-item__title')?.textContent).toBe('Home');
    expect(container.querySelector('.cinder-grouped-list-item__subtitle')?.textContent).toBe('On');
    for (const part of ['leading', 'lead', 'photo', 'trailing', 'action', 'chevron']) {
      expect(container.querySelector(`.cinder-grouped-list-item__${part}`)).toBeNull();
    }
  });

  // COR-2329: on a phone "Yesterday, 4:12 PM" broke across two lines and squeezed the title.
  test('a trailing value stays on one line at the top of the row', () => {
    const css = readFileSync(new URL('./grouped-list-item.css', import.meta.url), 'utf8');
    const trailing = declarationsFor(css, '.cinder-grouped-list-item__trailing');
    // The value sits on the title's first line, while the chevron centres on the row (COR-2688).
    expect(trailing.get('white-space')).toBe('nowrap');
    expect(trailing.get('align-self')).toBe('flex-start');
    expect(declarationsFor(css, '.cinder-grouped-list-item__chevron').get('inset')).toBe('0');
  });

  test('a trailing photo reserves no space when absent and renders when given', () => {
    const absent = render(GroupedListItem, { props: { title: text('A') } });
    expect(absent.container.querySelector('.cinder-grouped-list-item__photo')).toBeNull();
    const present = render(GroupedListItem, { props: { title: text('A'), photo: text('P') } });
    expect(present.container.querySelector('.cinder-grouped-list-item__photo')).not.toBeNull();
  });

  test('renders the leading kind, the lead column, the trailing value and the action', () => {
    const { container } = render(GroupedListItem, {
      props: {
        title: text('A'),
        leading: text('L'),
        leadingKind: 'control',
        lead: text('45 min left'),
        trailing: text('12'),
        action: text('Menu'),
      },
    });
    expect(
      container
        .querySelector('.cinder-grouped-list-item__leading')
        ?.getAttribute('data-cinder-leading'),
    ).toBe('control');
    expect(container.querySelector('.cinder-grouped-list-item__lead')?.textContent).toBe(
      '45 min left',
    );
    expect(container.querySelector('.cinder-grouped-list-item__trailing')?.textContent).toBe('12');
    expect(container.querySelector('.cinder-grouped-list-item__action')?.textContent).toBe('Menu');
  });

  test('defaults the leading kind to icon', () => {
    const { container } = render(GroupedListItem, {
      props: { title: text('A'), leading: text('L') },
    });
    expect(
      container
        .querySelector('.cinder-grouped-list-item__leading')
        ?.getAttribute('data-cinder-leading'),
    ).toBe('icon');
  });

  test('with href the title is the one link and a chevron is drawn', () => {
    const { container } = render(GroupedListItem, {
      props: { title: text('Home'), href: '/home' },
    });
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('/home');
    expect(container.querySelector('.cinder-grouped-list-item__chevron')).not.toBeNull();
    expect(
      container.querySelector('li')?.classList.contains('cinder-grouped-list-item--linked'),
    ).toBe(true);
  });

  test('chevron false hides the chevron on a link', () => {
    const { container } = render(GroupedListItem, {
      props: {
        title: text('Home'),
        href: '/home',
        chevron: false,
      },
    });
    expect(container.querySelector('.cinder-grouped-list-item__chevron')).toBeNull();
  });

  test('a _blank link carries noopener and noreferrer', () => {
    const { container } = render(GroupedListItem, {
      props: {
        title: text('Home'),
        href: '/home',
        target: '_blank',
        rel: 'external',
      },
    });
    const rel = container.querySelector('a')?.getAttribute('rel') ?? '';
    expect(rel.split(' ').toSorted()).toEqual(['external', 'noopener', 'noreferrer']);
  });

  test('a selected row without a link is the current item', () => {
    const { container } = render(GroupedListItem, {
      props: { title: text('Home'), selected: true },
    });
    expect(container.querySelector('li')?.getAttribute('aria-current')).toBe('true');
  });

  // COR-2329: Home's review and problem rows end in the button that is their point.
  test('draws each text action as a secondary small button, a link when it has href', () => {
    const { container } = render(GroupedListItem, {
      props: {
        title: text('Refund order 4471?'),
        actions: [
          { label: 'Review', href: '/reviews/1', changes: true },
          { label: 'Dismiss', onclick: () => {} },
        ],
      },
    });
    const row = container.querySelector('li');
    expect(row?.classList.contains('cinder-grouped-list-item--actions')).toBe(true);
    const buttons = [...container.querySelectorAll('.cinder-grouped-list-item__actions > *')];
    expect(buttons.map((button) => button.tagName)).toEqual(['A', 'BUTTON']);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Review', 'Dismiss']);
    expect(buttons[0]?.getAttribute('href')).toBe('/reviews/1');
    expect(buttons[0]?.hasAttribute('data-changes')).toBe(true);
    expect(buttons[1]?.hasAttribute('data-changes')).toBe(false);
    for (const button of buttons) {
      expect(button.classList.contains('button-variant-secondary')).toBe(true);
    }
  });

  test('an action with an accessibleName carries it as its accessible name over its visible label', () => {
    const { container } = render(GroupedListItem, {
      props: {
        title: text('OpenAI'),
        actions: [
          { label: 'Connect', accessibleName: 'Connect OpenAI', onclick: () => {} },
          { label: 'Open', accessibleName: 'Open OpenAI', href: '/openai' },
          { label: 'Plain', onclick: () => {} },
        ],
      },
    });
    const buttons = [...container.querySelectorAll('.cinder-grouped-list-item__actions > *')];
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Connect OpenAI',
      'Open OpenAI',
      null,
    ]);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      'Connect',
      'Open',
      'Plain',
    ]);
  });

  test('a row with no actions draws no actions part and no actions modifier', () => {
    const { container } = render(GroupedListItem, { props: { title: text('A'), actions: [] } });
    expect(container.querySelector('.cinder-grouped-list-item__actions')).toBeNull();
    expect(
      container.querySelector('li')?.classList.contains('cinder-grouped-list-item--actions'),
    ).toBe(false);
  });

  test('a disabled action keeps focus, says why, and does nothing when chosen', () => {
    let chosen = 0;
    const { container } = render(GroupedListItem, {
      props: {
        title: text('A'),
        actions: [
          {
            label: 'Review',
            onclick: () => {
              chosen += 1;
            },
            disabled: true,
            disabledReason: 'Off until it’s back',
          },
        ],
      },
    });
    const button = container.querySelector<HTMLButtonElement>(
      '.cinder-grouped-list-item__actions button',
    );
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(button?.hasAttribute('disabled')).toBe(false);
    const reasonId = button?.getAttribute('aria-describedby') ?? '';
    expect(container.querySelector(`[id="${reasonId}"]`)?.textContent).toBe('Off until it’s back');
    button?.click();
    expect(chosen).toBe(0);
  });

  test('stylesheet lifts the actions over the row link and drops them under the text, at their own width, in a narrow row', () => {
    const css = readFileSync(new URL('./grouped-list-item.css', import.meta.url), 'utf8')
      .replace(/\s+/g, ' ')
      .replace(/\/\*.*?\*\//g, '');
    expect(css).toMatch(/\.cinder-grouped-list-item__actions \{[^}]*z-index: 1/);
    // The row measures its own width (a container query), never the viewport's.
    expect(declarationsFor(css, '.cinder-grouped-list-item--actions').get('container')).toBe(
      'cinder-grouped-list-item / inline-size',
    );
    expect(css).not.toMatch(/@media \(width/);
    const phone =
      /@container cinder-grouped-list-item \(width < 26rem\) \{(.*?)\} \}/.exec(css)?.[1] ?? '';
    expect(phone).toContain('flex-wrap: wrap');
    // A line of their own, a row of buttons from the text's leading edge, each at its own width
    // (COR-2329: a button the width of the row read as a page-wide pill).
    expect(phone).toMatch(/__actions \{[^}]*flex: 1 0 100%[^}]*flex-flow: row wrap/);
    expect(phone).toMatch(/__actions \{[^}]*justify-content: flex-start/);
    // `max-inline-size` caps a name or its meta; a set width is what would stretch a button.
    expect(phone).not.toMatch(/(?<![\w-])inline-size: 100%/);
    expect(phone).not.toContain('align-items: stretch');
  });

  test('stylesheet insets the separator, fixes the action column, and styles by class only', () => {
    const css = readFileSync(new URL('./grouped-list-item.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.cinder-grouped-list-item__content \{[^}]*border-block-end/);
    expect(css).not.toMatch(/\.cinder-grouped-list-item \{[^}]*border/);
    // COR-2917: the action column is a minimum, so a text button widens it instead of clipping.
    const action = /\.cinder-grouped-list-item__action \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(action).toContain('min-inline-size: 2.75rem;');
    expect(action).not.toMatch(/(?<!min-)inline-size:/);
    expect(css).toMatch(/\.cinder-grouped-list-item__lead \{[^}]*inline-size: 5rem/);
    expect(css).not.toMatch(/\.cinder-grouped-list-item[\w-]*\s+(span|p|div|a|li)\b/);
  });
});

/** What Enter or Space on the focused element does: a button is clicked, a row is not. */
async function press(key: 'Enter' | ' '): Promise<void> {
  const focused = document.activeElement as HTMLElement;
  await fireEvent.keyDown(focused, { key });
  if (focused instanceof HTMLButtonElement) await fireEvent.click(focused);
}

describe('GroupedListItem action keys', () => {
  const fired: string[] = [];
  const action = (name: string, keyed = true) => ({
    label: name,
    ...(keyed ? { key: name } : {}),
    onclick: () => fired.push(name),
  });

  afterEach(() => {
    cleanup();
    fired.length = 0;
  });

  function rowWith(actions: ReturnType<typeof action>[]) {
    const view = render(GroupedListItem, { props: { title: text('Row'), actions } });
    const button = (name: string) =>
      [...view.container.querySelectorAll('button')].find(
        (candidate) => candidate.textContent.trim() === name,
      )!;
    const change = async (next: ReturnType<typeof action>[]) => {
      await view.rerender({ actions: next });
      await tick();
    };
    return { ...view, button, change, row: view.container.querySelector('li')! };
  }

  test.each([
    ['an action arrives before the focused one', ['choose'], 'choose', ['forget', 'choose']],
    ['the focused action is replaced', ['drain', 'choose'], 'drain', ['forget', 'choose']],
    ['the focused action goes and another slides down', ['drain', 'choose'], 'drain', ['choose']],
    ['every action goes', ['drain'], 'drain', []],
  ])('when %s, no other action fires', async (_, before, held, after) => {
    const { button, change, row } = rowWith(before.map((name) => action(name)));
    button(held).focus();

    await change(after.map((name) => action(name)));

    const stays = after.includes(held);
    expect(document.activeElement).toBe(stays ? button(held) : row);
    await press('Enter');
    await press(' ');
    expect(fired).toEqual(stays ? [held, held] : []);
  });

  test('the row stops being focusable once focus leaves it', async () => {
    const { button, change, row } = rowWith([action('drain')]);
    expect(row.hasAttribute('tabindex')).toBe(false);
    button('drain').focus();

    await change([]);
    expect(row.getAttribute('tabindex')).toBe('-1');
    row.blur();

    expect(row.hasAttribute('tabindex')).toBe(false);
  });

  test('a button without a key keeps focus when it changes its label in place', async () => {
    const { button, change } = rowWith([action('Pause', false)]);
    const held = button('Pause');
    held.focus();

    await change([action('Resume', false)]);

    expect(document.activeElement).toBe(held);
    await press('Enter');
    expect(fired).toEqual(['Resume']);
  });

  test('a key that looks like a position does not collide with one', async () => {
    const { container, change } = rowWith([action('first', false), action('0')]);
    await change([action('first', false), action('1'), action('0')]);

    expect(container.querySelectorAll('button')).toHaveLength(3);
  });

  test.each(['x', 'y'])('keeps focus on %s when the two buttons swap places', async (held) => {
    const { button, change } = rowWith([action('x'), action('y')]);
    const focused = button(held);
    focused.focus();

    await change([action('y'), action('x')]);
    await press('Enter');

    expect(document.activeElement).toBe(focused);
    expect(fired).toEqual([held]);
  });

  test.each(['x', 'y'])(
    'leaves focus where it was moved on purpose while %s was being moved',
    async (held) => {
      const elsewhere = document.body.appendChild(document.createElement('input'));
      const { button, rerender } = rowWith([action('x'), action('y')]);
      button(held).focus();

      const changing = rerender({ actions: [action('y'), action('x')] });
      flushSync();
      elsewhere.focus();
      await changing;
      await tick();

      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
    },
  );

  test('a row without focus takes none when its actions change', async () => {
    const { change } = rowWith([action('drain')]);

    await change([]);

    expect(document.activeElement).toBe(document.body);
  });
});
