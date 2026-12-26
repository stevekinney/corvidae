/// <reference lib="dom" />
import { describe, expect, mock, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { fireEvent, render } = await import('@testing-library/svelte');
const { default: SelectableRow } = await import('./selectable-row.svelte');
const { default: SelectableRowFixture } = await import('./selectable-row.fixture.svelte');

test('the primary action uses the shared touch row minimum', async () => {
  const css = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
  expect(declarationsFor(css, '.cinder-selectable-row__primary').get('min-block-size')).toBe(
    'var(--cinder-list-row-min-height)',
  );
});

test('a meta snippet that draws nothing takes no space', async () => {
  const css = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
  expect(declarationsFor(css, '.cinder-selectable-row__meta:empty').get('display')).toBe('none');
});

function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
    setup: () => {},
  }));
}

describe('SelectableRow selected indicator', () => {
  const rowWith = (props: Record<string, unknown>) =>
    render(SelectableRow, {
      props: { title: textSnippet('Title'), selectedState: 'current', ...props },
    }).container.querySelector('.cinder-selectable-row');

  test('marks a selected row that asks for the tint alone, and still says it is current', () => {
    const row = rowWith({ selected: true, selectedIndicator: 'tint' });

    expect(row?.getAttribute('data-cinder-selected-indicator')).toBe('tint');
    expect(row?.querySelector('button')?.getAttribute('aria-current')).toBe('true');
  });

  test('adds nothing to a row left at the default, or to one that is not selected', () => {
    expect(rowWith({ selected: true })?.hasAttribute('data-cinder-selected-indicator')).toBe(false);
    expect(
      rowWith({ selectedIndicator: 'tint' })?.hasAttribute('data-cinder-selected-indicator'),
    ).toBe(false);
  });
});

describe('SelectableRow arrow', () => {
  const arrowIn = (props: Record<string, unknown>) =>
    render(SelectableRow, {
      props: { title: textSnippet('Title'), ...props },
    }).container.querySelector('.cinder-selectable-row__primary .cinder-selectable-row__arrow');

  test('is part of the primary action and adds nothing to its name', () => {
    expect(arrowIn({ opensDetail: true })?.getAttribute('aria-hidden')).toBe('true');
  });

  test('is left out by default, beside trailing actions and in the status layout', () => {
    expect(arrowIn({})).toBeNull();
    expect(arrowIn({ opensDetail: true, trailingActions: textSnippet('Pin') })).toBeNull();
    expect(arrowIn({ opensDetail: true, layout: 'status' })).toBeNull();
  });
});

describe('SelectableRow description clamp', () => {
  function descriptionOf(container: Element) {
    return container.querySelector('.cinder-selectable-row__description');
  }

  test('clamps the description to two lines by default, in a button and in a link row', async () => {
    const css = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
    const button = render(SelectableRow, {
      props: { title: textSnippet('Title'), description: textSnippet('A long description') },
    });
    const link = render(SelectableRow, {
      props: {
        href: '/x',
        title: textSnippet('Title'),
        description: textSnippet('A long description'),
      },
    });

    expect(descriptionOf(button.container)?.hasAttribute('data-cinder-clamp')).toBe(true);
    expect(descriptionOf(link.container)?.hasAttribute('data-cinder-clamp')).toBe(true);
    expect(css).toMatch(
      /\.cinder-selectable-row__description\[data-cinder-clamp\]\s*\{[^}]*-webkit-line-clamp:\s*2;[^}]*overflow:\s*hidden;/,
    );
  });

  test('clampDescription={false} shows the whole description', () => {
    const { container } = render(SelectableRow, {
      props: {
        clampDescription: false,
        title: textSnippet('Title'),
        description: textSnippet('A long description'),
      },
    });

    expect(descriptionOf(container)?.hasAttribute('data-cinder-clamp')).toBe(false);
  });
});

describe('SelectableRow', () => {
  test('keeps status, title, time, and description in an opt-in two-line primary action', async () => {
    const css = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
    const { container, getByRole } = render(SelectableRow, {
      props: {
        layout: 'status',
        onclick: mock(),
        title: textSnippet('Refund order 4471 for $42.00?'),
        leading: textSnippet('Escalated'),
        status: textSnippet('Waiting on you'),
        time: textSnippet('4 min'),
        description: textSnippet('Approval Tool runner'),
      },
    });

    const primary = container.querySelector<HTMLElement>('.cinder-selectable-row__primary');
    if (primary === null) throw new Error('The status row has no primary action.');
    expect(primary?.tagName).toBe('BUTTON');
    expect(primary?.querySelector('.cinder-selectable-row__status--has-leading')?.textContent).toBe(
      'Escalated Waiting on you',
    );
    expect(
      getByRole('button', {
        name: /Escalated.*Waiting on you.*Refund order 4471 for \$42\.00\?.*4 min.*Approval Tool runner/,
      }),
    ).toBe(primary);
    expect(primary?.querySelector('.cinder-selectable-row__status')?.textContent).toBe(
      'Escalated Waiting on you',
    );
    expect(primary?.querySelector('.cinder-selectable-row__time')?.textContent).toBe('4 min');
    expect(primary?.querySelector('.cinder-selectable-row__description')?.textContent).toBe(
      'Approval Tool runner',
    );
    expect(css).toMatch(
      /grid-template-areas:\s*'status title time'\s*'status description description'\s*'status meta meta';/,
    );
    expect(css).toMatch(/@container cinder-selectable-row \(inline-size < 28rem\)/);
    expect(css).toMatch(/overflow-wrap:\s*normal;[\s\S]*word-break:\s*normal;/);
    expect(css).toContain('.cinder-selectable-row__meta:has(> [hidden]:only-child)');
    expect(css).toContain(
      '.cinder-selectable-row--status-layout .cinder-selectable-row__status--has-leading',
    );
  });

  test('centers leading content and trailing actions on the row axis', async () => {
    const css = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
    expect(css).toMatch(/\.cinder-selectable-row\s*\{[^}]*align-items:\s*center;/);
    expect(css).toMatch(
      /\.cinder-selectable-row__trailing-actions\s*\{[^}]*align-self:\s*center;[^}]*padding-block:\s*0;/,
    );
  });

  test('rounds every state with the small radius and rings the whole row for its primary action', async () => {
    const css = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-selectable-row\s*\{[^}]*border-radius:\s*var\(--cinder-radius-sm\);/,
    );
    expect(css).toMatch(
      /\.cinder-selectable-row:has\(> \.cinder-selectable-row__primary:focus-visible\),[^{]*\{[^}]*box-shadow: var\(--_cinder-focus-ring-shadow\);/,
    );
    expect(css).toMatch(/\.cinder-selectable-row__primary:focus-visible \{\s*outline: none;\s*\}/);
  });

  test('never reveals trailing actions only on hover or focus', async () => {
    const css = await Bun.file(new URL('./selectable-row.css', import.meta.url)).text();
    const rulesTargetingActions = [
      ...css.matchAll(/([^{}]*cinder-selectable-row__trailing-actions[^{}]*)\{([^{}]*)\}/g),
    ];

    expect(rulesTargetingActions.length).toBeGreaterThan(0);
    for (const [, selector, declarations] of rulesTargetingActions) {
      expect(selector).not.toMatch(/:hover|:focus-within/);
      expect(declarations).not.toMatch(/opacity:\s*0|visibility:\s*hidden|display:\s*none/);
    }
  });

  test('renders its trailing actions without any hover, focus, or selection', () => {
    const { container, getByRole } = render(SelectableRowFixture, {
      props: { onPrimary: mock(), onRename: mock(), onOpenExternal: mock() },
    });
    const trailing = container.querySelector('.cinder-selectable-row__trailing-actions');

    expect(trailing).not.toBeNull();
    expect(trailing?.hasAttribute('hidden')).toBe(false);
    expect(trailing?.hasAttribute('inert')).toBe(false);
    expect(getByRole('button', { name: 'Rename' })).toBeTruthy();
    expect(getByRole('link', { name: 'Open externally' })).toBeTruthy();
  });

  test('renders a native primary button and sibling trailing actions without nested controls', () => {
    const onPrimary = mock();
    const onRename = mock();
    const onOpenExternal = mock();
    const { container } = render(SelectableRowFixture, {
      props: { onPrimary, onRename, onOpenExternal },
    });

    const root = container.querySelector('.cinder-selectable-row');
    const primary = root?.querySelector('.cinder-selectable-row__primary');
    const trailing = root?.querySelector('.cinder-selectable-row__trailing-actions');

    expect(root?.tagName).toBe('DIV');
    expect(primary?.parentElement === root).toBe(true);
    expect(trailing?.parentElement === root).toBe(true);
    expect(primary?.tagName).toBe('BUTTON');
    expect(primary?.getAttribute('type')).toBe('button');
    expect(trailing?.querySelectorAll('button, a')).toHaveLength(2);
    expect(primary?.querySelector('button, a, input, select, textarea')).toBeNull();
    expect(primary?.textContent).toContain('A deliberately long session title');
    expect(primary?.textContent).toContain('Running, Updated now');
  });

  test('pointer activation remains isolated between the primary and trailing actions', async () => {
    const onPrimary = mock();
    const onRename = mock();
    const onOpenExternal = mock((event: MouseEvent) => event.preventDefault());
    const { getByRole } = render(SelectableRowFixture, {
      props: { onPrimary, onRename, onOpenExternal },
    });

    await fireEvent.click(getByRole('button', { name: /deliberately long session title/i }));
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(onRename).not.toHaveBeenCalled();

    await fireEvent.click(getByRole('button', { name: 'Rename' }));
    await fireEvent.click(getByRole('link', { name: 'Open externally' }));
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onOpenExternal).toHaveBeenCalledTimes(1);
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  test('renders a native link primary action with current state and secure external-link rel', () => {
    const { container } = render(SelectableRow, {
      props: {
        href: '/sessions/42',
        target: '_blank',
        rel: 'nofollow',
        selected: true,
        currentValue: 'page',
        title: textSnippet('Session 42'),
      },
    });

    const primary = container.querySelector('.cinder-selectable-row__primary');
    expect(primary?.tagName).toBe('A');
    expect(primary?.getAttribute('href')).toBe('/sessions/42');
    expect(primary?.getAttribute('aria-current')).toBe('page');
    expect(primary?.getAttribute('aria-pressed')).toBeNull();
    const relTokens = primary?.getAttribute('rel')?.split(' ');
    relTokens?.sort();
    expect(relTokens).toEqual(['nofollow', 'noopener', 'noreferrer']);
  });

  test('de-duplicates rel tokens case-insensitively while preserving first-seen casing', () => {
    const { container } = render(SelectableRow, {
      props: {
        href: '/sessions/42',
        target: '_BLANK',
        rel: 'NoOpener noopener sponsored',
        title: textSnippet('Session 42'),
      },
    });

    expect(container.querySelector('a')?.getAttribute('rel')).toBe('NoOpener sponsored noreferrer');
  });

  test('maps button selection to aria-pressed and forwards native attributes', () => {
    const { container } = render(SelectableRow, {
      props: {
        onclick: () => {},
        selected: true,
        disabled: true,
        name: 'session',
        title: textSnippet('Selected session'),
      },
    });

    const primary = container.querySelector('.cinder-selectable-row__primary');
    expect(primary?.getAttribute('aria-pressed')).toBe('true');
    expect(primary?.getAttribute('aria-current')).toBeNull();
    expect(primary?.getAttribute('name')).toBe('session');
    expect(primary?.hasAttribute('disabled')).toBe(true);
    expect(
      container.querySelector('.cinder-selectable-row')?.getAttribute('data-cinder-selected'),
    ).toBe('');
  });

  test('maps current button selection to aria-current without toggle semantics', () => {
    const { container } = render(SelectableRow, {
      props: {
        selected: true,
        selectedState: 'current',
        currentValue: 'step',
        title: textSnippet('Current session'),
      },
    });

    const primary = container.querySelector('.cinder-selectable-row__primary');
    expect(primary?.getAttribute('aria-current')).toBe('step');
    expect(primary?.getAttribute('aria-pressed')).toBeNull();
  });

  test('uses generic current semantics by default for a current button row', () => {
    const { container } = render(SelectableRow, {
      props: {
        selected: true,
        selectedState: 'current',
        title: textSnippet('Current session'),
      },
    });

    const primary = container.querySelector('.cinder-selectable-row__primary');
    expect(primary?.getAttribute('aria-current')).toBe('true');
    expect(primary?.getAttribute('aria-pressed')).toBeNull();
  });

  test('supports a native submit button without an onclick handler', () => {
    const { container } = render(SelectableRow, {
      props: {
        type: 'submit',
        title: textSnippet('Submit session'),
      },
    });

    const primary = container.querySelector('.cinder-selectable-row__primary');
    expect(primary?.tagName).toBe('BUTTON');
    expect(primary?.getAttribute('type')).toBe('submit');
  });
});
