/// <reference lib="dom" />
import { describe, expect, mock, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { readComponentVariables } from '@lostgradient/component-tooling/scripts/lib/metadata-files.ts';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { fireEvent, render } = await import('@testing-library/svelte');
const { default: ActionRow } = await import('./action-row.svelte');
const actionRowVariables = readComponentVariables('action-row');

function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
    setup: () => {},
  }));
}

describe('ActionRow', () => {
  test('renders a full-width native button row with content regions', () => {
    const { container } = render(ActionRow, {
      props: {
        leading: textSnippet('leading'),
        title: textSnippet('Primary row'),
        description: textSnippet('Description text'),
        meta: textSnippet('Updated now'),
        trailing: textSnippet('trailing'),
      },
    });

    const row = container.querySelector('.cinder-action-row');
    expect(row?.tagName).toBe('BUTTON');
    expect(row?.getAttribute('type')).toBe('button');
    expect(row?.querySelector('.cinder-action-row__leading')?.textContent).toContain('leading');
    expect(row?.querySelector('.cinder-action-row__title')?.textContent).toContain('Primary row');
    expect(row?.querySelector('.cinder-action-row__description')?.textContent).toContain(
      'Description text',
    );
    expect(row?.querySelector('.cinder-action-row__meta')?.textContent).toContain('Updated now');
    expect(row?.querySelector('.cinder-action-row__trailing')?.textContent).toContain('trailing');
  });

  test('maps selected state to aria-pressed by default', () => {
    const { container } = render(ActionRow, {
      props: { selected: true, title: textSnippet('Selected run') },
    });

    const row = container.querySelector('.cinder-action-row');
    expect(row?.getAttribute('aria-pressed')).toBe('true');
    expect(row?.getAttribute('aria-current')).toBeNull();
    expect(row?.getAttribute('data-cinder-selected')).toBe('');
  });

  test('maps current selected state to aria-current', () => {
    const { container } = render(ActionRow, {
      props: {
        selected: true,
        selectedState: 'current',
        currentValue: 'step',
        title: textSnippet('Current step'),
      },
    });

    const row = container.querySelector('.cinder-action-row');
    expect(row?.getAttribute('aria-current')).toBe('step');
    expect(row?.getAttribute('aria-pressed')).toBeNull();
  });

  test('omits aria-current when current mode is not selected', () => {
    const { container } = render(ActionRow, {
      props: {
        selected: false,
        selectedState: 'current',
        title: textSnippet('Other step'),
      },
    });

    const row = container.querySelector('.cinder-action-row');
    expect(row?.getAttribute('aria-current')).toBeNull();
    expect(row?.getAttribute('aria-pressed')).toBeNull();
    expect(row?.getAttribute('data-cinder-selected')).toBeNull();
  });

  test('clicking the row calls the consumer handler', async () => {
    const onclick = mock();
    const { container } = render(ActionRow, {
      props: { onclick, title: textSnippet('Clickable run') },
    });

    const row = requiredInstance(container.querySelector('.cinder-action-row'), HTMLButtonElement);
    await fireEvent.click(row);

    expect(onclick).toHaveBeenCalledTimes(1);
  });

  test('disabled rows keep native disabled behavior', async () => {
    const onclick = mock();
    const { container } = render(ActionRow, {
      props: { disabled: true, onclick, title: textSnippet('Disabled run') },
    });

    const row = requiredInstance(container.querySelector('.cinder-action-row'), HTMLButtonElement);
    expect(row.disabled).toBe(true);
    await fireEvent.click(row);
    expect(onclick).not.toHaveBeenCalled();
  });

  test('custom class is surfaced on the root button', () => {
    const { container } = render(ActionRow, {
      props: {
        class: 'timeline-row',
        title: textSnippet('Timeline row'),
      },
    });

    const row = container.querySelector('.cinder-action-row');
    expect(row?.classList.contains('timeline-row')).toBe(true);
  });

  test('public CSS variables cover dense timeline subparts', async () => {
    expect(actionRowVariables).toEqual([
      '--cinder-action-row-body-gap',
      '--cinder-action-row-description-font-size',
      '--cinder-action-row-layout-column-gap',
      '--cinder-action-row-layout-row-gap',
      '--cinder-action-row-meta-font-size',
      '--cinder-action-row-padding-block',
      '--cinder-action-row-padding-inline',
      '--cinder-action-row-title-font-size',
      '--cinder-action-row-trailing-gap',
    ]);

    const css = await Bun.file(new URL('./action-row.css', import.meta.url)).text();
    expect(css).toContain('padding: var(--cinder-action-row-padding-block,');
    expect(css).toContain('column-gap: var(--cinder-action-row-layout-column-gap,');
    expect(css).toContain('gap: var(--cinder-action-row-body-gap,');
    expect(css).toContain('font-size: var(--cinder-action-row-description-font-size,');
    expect(css).toContain('font-size: var(--cinder-action-row-meta-font-size,');
  });
});

describe('ActionRow selected cue', () => {
  test('a selected row draws a bar down its inline start, a cue that is not colour alone', async () => {
    const css = await Bun.file(new URL('./action-row.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-action-row\[data-cinder-selected\]::before \{[^}]*content: '';[^}]*inset-block: 0;[^}]*inset-inline: 0;[^}]*margin-inline-end: auto;[^}]*background: var\(--cinder-accent-solid\);/s,
    );
    // The bar runs the row's full height, so the corners it touches are square.
    expect(css).toMatch(
      /\.cinder-action-row\[data-cinder-selected\] \{[^}]*border-start-start-radius: 0;\s*border-end-start-radius: 0;/s,
    );
    // The bar positions against the row.
    expect(css).toMatch(/\.cinder-action-row\[data-cinder-selected\] \{[^}]*position: relative;/s);
  });
});

describe('ActionRow type scale', () => {
  test('the trailing slot sets its own size and the title is medium weight', async () => {
    // The row is a button with `font: inherit`, so an unset trailing slot rendered at the page's
    // body size and the time outranked the title.
    const css = await Bun.file(new URL('./action-row.css', import.meta.url)).text();
    // The rule that starts at the line's own indent: the forced-colors selector list also ends in
    // `.cinder-action-row__trailing {`, at a deeper indent.
    const trailing = css.match(/^ {2}\.cinder-action-row__trailing \{([^}]*)\}/m)?.[1] ?? '';
    expect(trailing).toContain('font-size: var(--cinder-text-sm)');
    expect(trailing).toContain('tabular-nums');
    const title = css.match(/\.cinder-action-row__title \{([^}]*)\}/)?.[1] ?? '';
    expect(title).toContain('font-weight: var(--cinder-font-medium)');
  });
});

describe('ActionRow rest-state cue', () => {
  test('an unselected row ends in a chevron by default and chevron={false} removes it', () => {
    const shown = render(ActionRow, { props: { title: textSnippet('Row') } });
    expect(shown.container.querySelector('.cinder-action-row__chevron')).not.toBeNull();
    expect(shown.container.querySelector('.cinder-action-row--has-trailing')).not.toBeNull();
    shown.unmount();

    const hidden = render(ActionRow, { props: { title: textSnippet('Row'), chevron: false } });
    expect(hidden.container.querySelector('.cinder-action-row__chevron')).toBeNull();
    expect(hidden.container.querySelector('.cinder-action-row--has-trailing')).toBeNull();
  });

  test('the chevron follows the trailing value and the meta line is on the small step', async () => {
    const { container } = render(ActionRow, {
      props: { title: textSnippet('Row'), trailing: textSnippet('09:00') },
    });
    const trailing = container.querySelector('.cinder-action-row__trailing');
    expect(trailing?.textContent).toContain('09:00');
    expect(trailing?.lastElementChild?.classList.contains('cinder-action-row__chevron')).toBe(true);
    const css = await Bun.file(new URL('./action-row.css', import.meta.url)).text();
    expect(css).toContain('var(--cinder-action-row-meta-font-size, var(--cinder-text-sm))');
  });
});
