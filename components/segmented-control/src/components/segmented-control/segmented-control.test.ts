/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { tick } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';

import {
  atRuleDeclarationsFor,
  declarationsFor,
} from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom, trackTimers } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

setupHappyDom();

const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/svelte');
const { default: Fixture } = await import('../../test/fixtures/segmented-control-fixture.svelte');

beforeEach(() => document.body.replaceChildren());
afterEach(() => cleanup());

type Option = { value: string; label: string; disabled?: boolean; controls?: string };

const options: readonly Option[] = [
  { value: 'source', label: 'Source' },
  { value: 'rendered', label: 'Rendered' },
  { value: 'diff', label: 'Diff', disabled: true },
];

const allDisabledOptions: readonly Option[] = [
  { value: 'a', label: 'A', disabled: true },
  { value: 'b', label: 'B', disabled: true },
];

/** An empty form on the page, and what it sends under a name. */
function placeForm() {
  const form = document.createElement('form');
  document.body.append(form);
  return { form, sent: (name: string) => new FormData(form).getAll(name).map(String) };
}

// ── Single mode ─────────────────────────────────────────────────────────────

describe('SegmentedControl — single mode', () => {
  test('renders role="radiogroup" with the provided accessible name', () => {
    render(Fixture, {
      props: { id: 'document-view', value: 'source', label: 'Document view', options },
    });
    expect(screen.getByRole('radiogroup', { name: 'Document view' })).not.toBeNull();
  });

  test('renders each option as role="radio" with correct aria-checked', () => {
    render(Fixture, {
      props: { id: 'document-view', value: 'source', label: 'Document view', options },
    });
    expect(screen.getByRole('radio', { name: 'Source' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Rendered' }).getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  test('clicking an enabled non-selected option updates bindable value', async () => {
    let selected: string | undefined = 'source';
    render(Fixture, {
      props: {
        id: 'document-view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Document view',
        options,
      },
    });

    await fireEvent.click(screen.getByRole('radio', { name: 'Rendered' }));
    expect(selected).toBe('rendered');
  });

  test('clicking the already-selected option is a no-op (selectionRequired default true)', async () => {
    let selected: string | undefined = 'source';
    render(Fixture, {
      props: {
        id: 'document-view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Document view',
        options,
      },
    });

    await fireEvent.click(screen.getByRole('radio', { name: 'Source' }));
    expect(selected).toBe('source');
  });

  test('clicking a disabled option is a no-op', async () => {
    let selected: string | undefined = 'source';
    render(Fixture, {
      props: {
        id: 'document-view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Document view',
        options,
      },
    });

    await fireEvent.click(screen.getByRole('radio', { name: 'Diff' }));
    expect(selected).toBe('source');
  });

  test('arrow navigation moves selection, skipping disabled options', async () => {
    let selected: string | undefined = 'source';
    render(Fixture, {
      props: {
        id: 'document-view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Document view',
        options,
      },
    });

    const radiogroup = screen.getByRole('radiogroup');
    await fireEvent.keyDown(radiogroup, { key: 'ArrowRight' });
    expect(selected).toBe('rendered');
    // Further ArrowRight skips disabled 'diff' and wraps to 'source'
    await fireEvent.keyDown(radiogroup, { key: 'ArrowRight' });
    expect(selected).toBe('source');
  });

  test('with selectionRequired={false}, clicking the already-selected option clears value', async () => {
    let selected: string | undefined = 'source';
    render(Fixture, {
      props: {
        id: 'document-view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Document view',
        options,
        selectionRequired: false,
      },
    });

    await fireEvent.click(screen.getByRole('radio', { name: 'Source' }));
    expect(selected).toBeUndefined();
  });

  test('with invalid value, first non-disabled option holds tabindex="0"', () => {
    render(Fixture, {
      props: {
        id: 'document-view',
        value: 'nonexistent',
        label: 'Document view',
        options,
      },
    });

    const source = screen.getByRole('radio', { name: 'Source' });
    const rendered = screen.getByRole('radio', { name: 'Rendered' });
    expect(source.getAttribute('tabindex')).toBe('0');
    expect(rendered.getAttribute('tabindex')).toBe('-1');
    expect(source.getAttribute('aria-checked')).toBe('false');
    expect(rendered.getAttribute('aria-checked')).toBe('false');
  });

  test('group-level disabled: clicks are no-ops; root has aria-disabled="true"', async () => {
    let selected: string | undefined = 'source';
    render(Fixture, {
      props: {
        id: 'document-view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Document view',
        options,
        disabled: true,
      },
    });

    const group = screen.getByRole('radiogroup');
    expect(group.getAttribute('aria-disabled')).toBe('true');
    await fireEvent.click(screen.getByRole('radio', { name: 'Rendered' }));
    expect(selected).toBe('source');
  });

  // s2#15: a disabled control looked the same as an enabled one. Its track loses the fill and its
  // chosen segment drops the raised pill for the disabled fill and edge. The chosen segment is a
  // selection mark, like a disabled checked checkbox, so it keeps `fill.disabled` even though a
  // disabled field's fill recedes to the inset in light.
  test('group-level disabled: the track and the chosen segment take the disabled look', () => {
    const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\.cinder-segmented-control\[aria-disabled='true'\]:not\(\[data-cinder-variant='tablist'\]\):not\(\s*\[data-cinder-detached\]\s*\) \{\s*background: var\(--_cinder-segmented-control-disabled-track, transparent\);\s*box-shadow: var\(\s*--_cinder-segmented-control-track-shadow,\s*inset 0 0 0 var\(--cinder-border-width\) var\(--cinder-control-border-disabled\)\s*\);/,
    );
    expect(css).toMatch(
      /\[data-cinder-pressed\]\s*\) \{\s*background: var\(--_cinder-segmented-control-disabled-pill, var\(--cinder-fill-disabled\)\);\s*box-shadow: var\(--_cinder-segmented-control-disabled-edge\);/,
    );
  });

  test('value set to string not in options: no option renders aria-checked="true"', () => {
    render(Fixture, {
      props: { id: 'document-view', value: 'nonexistent', label: 'Document view', options },
    });
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.getAttribute('aria-checked')).toBe('false');
    }
  });

  test('a named choice is sent by its native radio', async () => {
    const { form, sent } = placeForm();
    render(Fixture, {
      target: form,
      props: {
        id: 'document-view',
        name: 'view',
        value: 'source',
        label: 'Document view',
        options,
      },
    });
    expect(sent('view')).toEqual(['source']);
    await fireEvent.click(screen.getByRole('radio', { name: 'Rendered' }));
    expect(sent('view')).toEqual(['rendered']);
  });

  test('a chosen value that no option holds is sent too', () => {
    const { form, sent } = placeForm();
    render(Fixture, {
      target: form,
      props: { id: 'view', name: 'view', value: 'legacy', label: 'View', options },
    });
    expect(sent('view')).toEqual(['legacy']);
  });

  test('form reset restores the initial single selection', async () => {
    const form = document.createElement('form');
    document.body.append(form);
    let selected: string | undefined = 'source';
    render(Fixture, {
      target: form,
      props: {
        id: 'document-view',
        name: 'view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Document view',
        options,
      },
    });

    await fireEvent.click(screen.getByRole('radio', { name: 'Rendered' }));
    expect(selected).toBe('rendered');

    form.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }));
    await waitFor(() => expect(selected).toBe('source'));
    await tick();

    expect(selected).toBe('source');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Source' }).checked).toBe(true);
  });

  test('all options disabled: no tabindex="0"', () => {
    render(Fixture, {
      props: { id: 'document-view', label: 'Document view', options: allDisabledOptions },
    });

    const group = screen.getByRole('radiogroup');
    expect(group.getAttribute('aria-disabled')).toBeNull();

    for (const button of screen.getAllByRole('radio')) {
      expect(button.getAttribute('tabindex')).toBe('-1');
    }
  });

  test('empty options: group renders with no radio buttons', () => {
    render(Fixture, { props: { id: 'document-view', label: 'Document view', options: [] } });
    const group = screen.getByRole('radiogroup');
    expect(group.getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  test('selected-but-disabled segment: tabindex="0" moves to first enabled segment', () => {
    // Per C6: if value is on a disabled segment, that segment shows aria-checked=true
    // but tabindex="0" moves to the first enabled segment so keyboard nav has an entry.
    const optionsWithDisabledSelected: readonly Option[] = [
      { value: 'a', label: 'Alpha', disabled: true },
      { value: 'b', label: 'Bravo' },
      { value: 'c', label: 'Charlie' },
    ];

    render(Fixture, {
      props: {
        id: 'sel-disabled',
        value: 'a',
        label: 'Selection',
        options: optionsWithDisabledSelected,
      },
    });

    const alpha = screen.getByRole('radio', { name: 'Alpha' });
    const bravo = screen.getByRole('radio', { name: 'Bravo' });
    expect(alpha.getAttribute('aria-checked')).toBe('true');
    expect(alpha.getAttribute('aria-disabled')).toBe('true');
    expect(alpha.getAttribute('tabindex')).toBe('-1');
    expect(bravo.getAttribute('tabindex')).toBe('0');
  });
});

// ── Multiple mode ────────────────────────────────────────────────────────────

describe('SegmentedControl — multiple mode', () => {
  const multiOptions: readonly Option[] = [
    { value: 'bold', label: 'Bold' },
    { value: 'italic', label: 'Italic' },
    { value: 'underline', label: 'Underline', disabled: true },
  ];

  test('renders role="group" (not radiogroup); no element has role="radio"', () => {
    const set = new SvelteSet<string>(['bold']);
    render(Fixture, {
      props: {
        id: 'text-format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: set,
      },
    });

    expect(screen.getByRole('group', { name: 'Text formatting' })).not.toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  test('group has accessible name from label; a hidden label still provides it to AT', () => {
    const set = new SvelteSet<string>();
    render(Fixture, {
      props: {
        id: 'text-format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: set,
        labelVisible: false,
      },
    });

    expect(screen.getByRole('group', { name: 'Text formatting' })).not.toBeNull();
  });

  test('each option exposes aria-pressed reflecting membership in the SvelteSet', () => {
    const set = new SvelteSet<string>(['bold']);
    render(Fixture, {
      props: {
        id: 'text-format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: set,
      },
    });

    const buttons = screen.getAllByRole('button');
    const bold = buttons.find((button) => button.textContent?.trim() === 'Bold');
    const italic = buttons.find((button) => button.textContent?.trim() === 'Italic');
    expect(bold?.getAttribute('aria-pressed')).toBe('true');
    expect(italic?.getAttribute('aria-pressed')).toBe('false');
  });

  test('a named multiple choice sends each chosen value once, a disabled one included', async () => {
    const selected = new SvelteSet(['bold', 'underline']);
    const { form, sent } = placeForm();
    render(Fixture, {
      target: form,
      props: {
        id: 'text-format',
        name: 'format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: selected,
      },
    });
    expect(sent('format')).toEqual(['bold', 'underline']);
    const underline = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Underline' });
    expect(underline.checked).toBe(true);
    expect(underline.disabled).toBe(true);
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Italic' }));
    expect(Array.from(selected)).toEqual(['bold', 'underline', 'italic']);
    expect(sent('format')).toEqual(['bold', 'italic', 'underline']);
  });

  test('a named multiple choice given a single value sends nothing', () => {
    const { form, sent } = placeForm();
    render(Fixture, {
      target: form,
      props: {
        id: 'text-format',
        name: 'format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: 'bold' as never,
      },
    });

    expect(sent('format')).toEqual([]);
  });

  test('a disabled named control sends nothing', () => {
    const selected = new SvelteSet(['bold', 'legacy']);
    const { form, sent } = placeForm();
    render(Fixture, {
      target: form,
      props: {
        id: 'text-format',
        name: 'format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: selected,
        disabled: true,
      },
    });
    expect(sent('format')).toEqual([]);
  });

  test('form reset restores the initial multiple selection', async () => {
    const { form, sent } = placeForm();
    const selected = new SvelteSet<string>(['bold']);
    render(Fixture, {
      target: form,
      props: {
        id: 'text-format',
        name: 'format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: selected,
      },
    });

    selected.add('italic');
    await tick();
    expect(Array.from(selected)).toEqual(['bold', 'italic']);

    form.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }));
    await waitFor(() => expect(sent('format')).toEqual(['bold']));
  });

  test('canceled form reset leaves the current multiple selection unchanged', async () => {
    const { form, sent } = placeForm();
    const selected = new SvelteSet<string>(['bold']);
    render(Fixture, {
      target: form,
      props: {
        id: 'text-format',
        name: 'format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: selected,
      },
    });

    selected.add('italic');
    await tick();
    form.addEventListener('reset', (event) => event.preventDefault());
    const timers = trackTimers();
    try {
      form.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }));
      await waitUntil(() => timers.active().size === 0, {
        message: 'the component finishes its form-reset timer',
      });
    } finally {
      timers.release();
    }

    await tick();

    expect(sent('format')).toEqual(['bold', 'italic']);
  });

  test('clicking an unpressed option adds it to the SvelteSet (reactivity check)', async () => {
    const set = new SvelteSet<string>();
    render(Fixture, {
      props: {
        id: 'text-format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: set,
      },
    });

    const buttons = screen.getAllByRole('button');
    const italic = buttons.find((button) => button.textContent?.trim() === 'Italic');
    expect(italic).toBeDefined();
    await fireEvent.click(italic!);
    expect(set.has('italic')).toBe(true);
    expect(italic?.getAttribute('aria-pressed')).toBe('true');
  });

  test('clicking a pressed option removes it from the SvelteSet', async () => {
    const set = new SvelteSet<string>(['bold']);
    render(Fixture, {
      props: {
        id: 'text-format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: set,
      },
    });

    const buttons = screen.getAllByRole('button');
    const bold = buttons.find((button) => button.textContent?.trim() === 'Bold');
    await fireEvent.click(bold!);
    expect(set.has('bold')).toBe(false);
  });

  test('clicking a disabled option is a no-op', async () => {
    const set = new SvelteSet<string>();
    render(Fixture, {
      props: {
        id: 'text-format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: set,
      },
    });

    const buttons = screen.getAllByRole('button');
    const underline = buttons.find((button) => button.textContent?.trim() === 'Underline');
    await fireEvent.click(underline!);
    expect(set.has('underline')).toBe(false);
  });

  test('group-level disabled: no click changes the SvelteSet; root has aria-disabled="true"', async () => {
    const set = new SvelteSet<string>();
    render(Fixture, {
      props: {
        id: 'text-format',
        label: 'Text formatting',
        options: multiOptions,
        selectionMode: 'multiple',
        value: set,
        disabled: true,
      },
    });

    const group = screen.getByRole('group');
    expect(group.getAttribute('aria-disabled')).toBe('true');

    const buttons = screen.getAllByRole('button');
    const italic = buttons.find((button) => button.textContent?.trim() === 'Italic');
    await fireEvent.click(italic!);
    expect(set.has('italic')).toBe(false);
  });
});

// ── Variants ─────────────────────────────────────────────────────────────────

describe('SegmentedControl — variants', () => {
  test('size prop sets data-cinder-size on the outer element; default is "md"', () => {
    const { container } = render(Fixture, {
      props: { id: 'view', label: 'View', options: [{ value: 'a', label: 'A' }] },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-size')).toBe('md');
  });

  test('size="sm" sets data-cinder-size="sm"', () => {
    const { container } = render(Fixture, {
      props: { id: 'view', label: 'View', options: [{ value: 'a', label: 'A' }], size: 'sm' },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-size')).toBe('sm');
  });

  test('size="lg" sets data-cinder-size="lg"', () => {
    const { container } = render(Fixture, {
      props: { id: 'view', label: 'View', options: [{ value: 'a', label: 'A' }], size: 'lg' },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-size')).toBe('lg');
  });

  test('detached=false (default): data-cinder-detached attribute is absent', () => {
    const { container } = render(Fixture, {
      props: { id: 'view', label: 'View', options: [{ value: 'a', label: 'A' }] },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.hasAttribute('data-cinder-detached')).toBe(false);
  });

  test('detached=true sets data-cinder-detached attribute', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        detached: true,
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-detached')).toBe('');
  });

  test('orientation="vertical" sets data-cinder-orientation and aria-orientation in single mode', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        orientation: 'vertical',
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-orientation')).toBe('vertical');
    expect(control?.getAttribute('aria-orientation')).toBe('vertical');
  });

  test('orientation="vertical" does NOT set aria-orientation in multiple mode', () => {
    const set = new SvelteSet<string>();
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        orientation: 'vertical',
        selectionMode: 'multiple',
        value: set,
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-orientation')).toBe('vertical');
    expect(control?.getAttribute('aria-orientation')).toBeNull();
  });

  test('fullWidth=false (default): data-cinder-full-width attribute is absent', () => {
    const { container } = render(Fixture, {
      props: { id: 'view', label: 'View', options: [{ value: 'a', label: 'A' }] },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.hasAttribute('data-cinder-full-width')).toBe(false);
  });

  test('fullWidth=true sets data-cinder-full-width attribute', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        fullWidth: true,
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-full-width')).toBe('');
  });

  test('unselected single-mode option does not have data-cinder-selected attribute', () => {
    render(Fixture, {
      props: {
        id: 'view',
        value: 'a',
        label: 'View',
        options: [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
      },
    });
    const b = screen.getByRole('radio', { name: 'B' });
    expect(b.hasAttribute('data-cinder-selected')).toBe(false);
  });

  test('unpressed multi-mode option does not have data-cinder-pressed attribute', () => {
    const set = new SvelteSet<string>();
    render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        selectionMode: 'multiple',
        value: set,
      },
    });
    const buttons = screen.getAllByRole('button');
    expect(buttons[0]?.hasAttribute('data-cinder-pressed')).toBe(false);
  });

  test('rest props pass through to the labelled group root', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        rest: { 'aria-describedby': 'hint-text' },
      },
    });
    const group = container.querySelector('[role="radiogroup"]');
    expect(group?.getAttribute('aria-describedby')).toBe('hint-text');
  });

  test('custom class merges with .cinder-segmented-control', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        className: 'extra',
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.classList.contains('extra')).toBe(true);
    expect(control?.classList.contains('cinder-segmented-control')).toBe(true);
  });

  test('single mode sets data-cinder-selection-mode="single"', () => {
    const { container } = render(Fixture, {
      props: { id: 'v1', label: 'View', options: [{ value: 'a', label: 'A' }] },
    });
    const group = container.querySelector('[role="radiogroup"]');
    expect(group?.getAttribute('data-cinder-selection-mode')).toBe('single');
  });

  test('multiple mode sets data-cinder-selection-mode="multiple"', () => {
    const set = new SvelteSet<string>();
    const { container } = render(Fixture, {
      props: {
        id: 'v2',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        selectionMode: 'multiple',
        value: set,
      },
    });
    const group = container.querySelector('[role="group"]');
    expect(group?.getAttribute('data-cinder-selection-mode')).toBe('multiple');
  });

  test('renders option leading content inside aria-hidden wrapper', () => {
    render(Fixture, {
      props: {
        id: 'document-view',
        value: 'source',
        label: 'Document view',
        options: [{ value: 'source', label: 'Source' }],
        showLeadingIcon: true,
      },
    });

    const source = screen.getByRole('radio', { name: 'Source' });
    const iconWrapper = source.querySelector('.cinder-segmented-control-option-icon');
    expect(iconWrapper?.getAttribute('aria-hidden')).toBe('true');
  });

  test('can render tab semantics for panel switching', () => {
    render(Fixture, {
      props: {
        id: 'review-view',
        value: 'editor',
        label: 'Review view',
        variant: 'tablist',
        options: [
          { value: 'editor', label: 'Editor', controls: 'editor-panel' },
          { value: 'diff', label: 'Diff', controls: 'diff-panel' },
        ],
      },
    });

    const tablist = screen.getByRole('tablist', { name: 'Review view' });
    const editor = screen.getByRole('tab', { name: 'Editor' });
    const diff = screen.getByRole('tab', { name: 'Diff' });

    expect(tablist).not.toBeNull();
    expect(editor.getAttribute('aria-selected')).toBe('true');
    expect(editor.getAttribute('aria-controls')).toBe('editor-panel');
    expect(diff.getAttribute('aria-selected')).toBe('false');
    expect(diff.getAttribute('aria-controls')).toBe('diff-panel');
  });

  test('navigation variant renders a labelled nav with real links and current state', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'cost-source',
        label: 'Cost source',
        variant: 'navigation',
        rest: { role: 'group' },
        value: undefined,
        options: [
          { value: 'actual', label: 'Actual', href: '/costs?source=actual', current: true },
          { value: 'forecast', label: 'Forecast', href: '/costs?source=forecast' },
        ],
      },
    });

    const navigation = screen.getByRole('navigation', { name: 'Cost source' });
    expect(navigation.tagName.toLowerCase()).toBe('nav');
    expect(navigation.getAttribute('role')).toBe('navigation');
    expect(navigation.getAttribute('data-cinder-variant')).toBe('navigation');
    expect(navigation.getAttribute('aria-orientation')).toBeNull();
    expect(navigation.querySelectorAll('input[type="hidden"]')).toHaveLength(0);

    const actual = screen.getByRole('link', { name: 'Actual' });
    const forecast = screen.getByRole('link', { name: 'Forecast' });
    expect(actual.getAttribute('href')).toBe('/costs?source=actual');
    expect(forecast.getAttribute('href')).toBe('/costs?source=forecast');
    expect(actual.getAttribute('aria-current')).toBe('page');
    expect(actual.getAttribute('data-cinder-current')).toBe('');
    expect(actual.getAttribute('role')).toBeNull();
    expect(actual.getAttribute('aria-checked')).toBeNull();
    expect(actual.getAttribute('aria-selected')).toBeNull();
    expect(actual.getAttribute('tabindex')).toBeNull();
    expect(container.querySelectorAll('[role="radio"], [role="tab"], button')).toHaveLength(0);
  });

  test('navigation variant omits hidden form inputs even when name is provided', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'cost-source',
        label: 'Cost source',
        name: 'source',
        variant: 'navigation',
        value: 'actual',
        options: [
          { value: 'actual', label: 'Actual', href: '/costs?source=actual', current: true },
          { value: 'forecast', label: 'Forecast', href: '/costs?source=forecast' },
        ],
      },
    });

    expect(container.querySelector('input[name="source"]')).toBeNull();
  });

  test('navigation variant never falls back to button segment semantics', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'cost-source',
        label: 'Cost source',
        variant: 'navigation',
        options: [
          { value: 'actual', label: 'Actual', href: '/costs?source=actual', current: true },
          { value: 'missing', label: 'Missing href' },
        ],
      },
    });

    expect(container.querySelectorAll('button, [role="radio"], [role="tab"]')).toHaveLength(0);
    expect(container.querySelectorAll('.cinder-segmented-control-option')).toHaveLength(2);

    const missing = screen.getByText('Missing href');
    expect(missing.tagName.toLowerCase()).toBe('a');
    expect(missing.getAttribute('href')).toBeNull();
    expect(missing.getAttribute('aria-disabled')).toBe('true');
  });

  test('disabled navigation segments override forwarded tabindex', () => {
    render(Fixture, {
      props: {
        id: 'cost-source',
        label: 'Cost source',
        variant: 'navigation',
        options: [
          {
            value: 'actual',
            label: 'Actual',
            href: '/costs?source=actual',
            disabled: true,
            tabindex: 0,
          },
        ],
      },
    });

    const actual = screen.getByText('Actual');
    expect(actual.tagName.toLowerCase()).toBe('a');
    expect(actual.getAttribute('aria-disabled')).toBe('true');
    expect(actual.getAttribute('tabindex')).toBe('-1');
  });

  test('invalid selectionMode="multiple" + variant="navigation" falls back to group semantics', () => {
    const value = new SvelteSet<string>(['actual']);
    const { container } = render(Fixture, {
      props: {
        id: 'cost-source',
        label: 'Cost source',
        name: 'source',
        selectionMode: 'multiple',
        variant: 'navigation',
        allowUnsupportedMultipleVariant: true,
        value,
        options: [
          { value: 'actual', label: 'Actual', href: '/costs?source=actual', current: true },
          { value: 'forecast', label: 'Forecast', href: '/costs?source=forecast' },
        ],
      },
    });

    const group = screen.getByRole('group', { name: 'Cost source' });
    expect(group.getAttribute('data-cinder-variant')).toBe('radiogroup');
    expect(screen.queryByRole('navigation')).toBeNull();

    const actual = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Actual' });
    expect(actual.checked).toBe(true);
    expect(container.querySelector('[href]')).toBeNull();
    expect(container.querySelector('input[name="source"]')?.getAttribute('value')).toBe('actual');
  });

  test('href-backed segments use href as their button value outside navigation mode', async () => {
    let value: string | undefined;
    const { container } = render(Fixture, {
      props: {
        id: 'cost-source',
        label: 'Cost source',
        get value() {
          return value;
        },
        set value(next: string | undefined) {
          value = next;
        },
        options: [
          { label: 'Actual', href: '/costs?source=actual' },
          { label: 'Forecast', href: '/costs?source=forecast' },
        ],
      },
    });

    const actual = screen.getByRole('radio', { name: 'Actual' });
    const forecast = screen.getByRole('radio', { name: 'Forecast' });

    await fireEvent.click(actual);
    expect(value).toBe('/costs?source=actual');
    await fireEvent.click(forecast);
    expect(value).toBe('/costs?source=forecast');
    expect(container.querySelectorAll('[data-cinder-segment-value=""]')).toHaveLength(0);
  });

  test('density="toolbar" sets data-cinder-density="toolbar" on the root', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        density: 'toolbar',
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-density')).toBe('toolbar');
  });

  test('omitting density does not set data-cinder-density', () => {
    const { container } = render(Fixture, {
      props: { id: 'view', label: 'View', options: [{ value: 'a', label: 'A' }] },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.hasAttribute('data-cinder-density')).toBe(false);
  });

  test('density="toolbar" with no explicit size resolves data-cinder-size="sm"', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        density: 'toolbar',
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-size')).toBe('sm');
    expect(control?.getAttribute('data-cinder-density')).toBe('toolbar');
  });

  test('density="toolbar" overrides size="md" to data-cinder-size="sm"', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        size: 'md',
        density: 'toolbar',
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-size')).toBe('sm');
    expect(control?.getAttribute('data-cinder-density')).toBe('toolbar');
  });

  test('density="toolbar" overrides size="lg" to data-cinder-size="sm"', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'view',
        label: 'View',
        options: [{ value: 'a', label: 'A' }],
        size: 'lg',
        density: 'toolbar',
      },
    });
    const control = container.querySelector('.cinder-segmented-control');
    expect(control?.getAttribute('data-cinder-size')).toBe('sm');
    expect(control?.getAttribute('data-cinder-density')).toBe('toolbar');
  });
});

// ── Tablist variant ──────────────────────────────────────────────────────────

describe('SegmentedControl — tablist variant', () => {
  // These tests pin the accessibility guardrails from
  // documentation/decisions/segmented-control-tablist-variant.md. They assert the
  // existing semantics are correct so the visual CSS does not advertise tab
  // behavior the interaction model fails to satisfy.
  //
  // `SegmentedControlController.handleKeydown` intentionally moves focus AND
  // updates value together in single mode (the C6 roving contract), so each
  // arrow press fires `onValueChange` exactly once. "Exactly once" is asserted as a
  // post-setup callback-count delta: snapshot the count after render, press one
  // key, assert the delta is 1, then assert the resulting selected tab.

  const tablistOptions: readonly Option[] = [
    { value: 'editor', label: 'Editor', controls: 'editor-panel' },
    { value: 'diff', label: 'Diff', controls: 'diff-panel' },
    { value: 'summary', label: 'Summary', controls: 'summary-panel' },
  ];

  test('horizontal tablist exposes role="tablist" and aria-orientation="horizontal"', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'review-view',
        value: 'editor',
        label: 'Review view',
        variant: 'tablist',
        options: tablistOptions,
      },
    });

    const tablist = screen.getByRole('tablist', { name: 'Review view' });
    expect(tablist).not.toBeNull();
    expect(tablist.getAttribute('aria-orientation')).toBe('horizontal');
    const root = container.querySelector('.cinder-segmented-control');
    expect(root?.getAttribute('data-cinder-variant')).toBe('tablist');
    expect(root?.getAttribute('data-cinder-selection-mode')).toBe('single');
  });

  test('preserves aria-selected and aria-controls on each tab', () => {
    render(Fixture, {
      props: {
        id: 'review-view',
        value: 'editor',
        label: 'Review view',
        variant: 'tablist',
        options: tablistOptions,
      },
    });

    const editor = screen.getByRole('tab', { name: 'Editor' });
    const diff = screen.getByRole('tab', { name: 'Diff' });
    const summary = screen.getByRole('tab', { name: 'Summary' });
    expect(editor.getAttribute('aria-selected')).toBe('true');
    expect(editor.getAttribute('aria-controls')).toBe('editor-panel');
    expect(diff.getAttribute('aria-selected')).toBe('false');
    expect(diff.getAttribute('aria-controls')).toBe('diff-panel');
    // Cover the last tab too, so a dropped/last-only aria-controls regression is caught.
    expect(summary.getAttribute('aria-controls')).toBe('summary-panel');
  });

  test('horizontal tablist moves the active tab with ArrowRight / ArrowLeft (exactly once per press)', async () => {
    let selected: string | undefined = 'editor';
    let changeCount = 0;
    render(Fixture, {
      props: {
        id: 'review-view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Review view',
        variant: 'tablist',
        options: tablistOptions,
        onValueChange: () => {
          changeCount += 1;
        },
      },
    });

    // Assert on the bound value (the controller's output), matching the
    // existing single-mode arrow-navigation tests. The fixture drives the DOM
    // from its own $bindable, so the externally controlled getter/setter used
    // here observes the controller's selection without re-rendering the DOM;
    // initial-render aria-selected wiring is covered by a separate test.
    const tablist = screen.getByRole('tablist');
    const countBeforeRight = changeCount;
    await fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(changeCount - countBeforeRight).toBe(1);
    expect(selected).toBe('diff');

    const countBeforeLeft = changeCount;
    await fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(changeCount - countBeforeLeft).toBe(1);
    expect(selected).toBe('editor');

    // Wrap-around: ArrowLeft from the first tab wraps to the last, and
    // ArrowRight from the last wraps back to the first — each firing onValueChange
    // exactly once.
    const countBeforeWrapStart = changeCount;
    await fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(changeCount - countBeforeWrapStart).toBe(1);
    expect(selected).toBe('summary');

    const countBeforeWrapEnd = changeCount;
    await fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(changeCount - countBeforeWrapEnd).toBe(1);
    expect(selected).toBe('editor');
  });

  test('vertical tablist exposes aria-orientation="vertical" and moves with ArrowDown / ArrowUp (exactly once per press)', async () => {
    let selected: string | undefined = 'editor';
    let changeCount = 0;
    render(Fixture, {
      props: {
        id: 'review-view',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Review view',
        variant: 'tablist',
        orientation: 'vertical',
        options: tablistOptions,
        onValueChange: () => {
          changeCount += 1;
        },
      },
    });

    const tablist = screen.getByRole('tablist');
    expect(tablist.getAttribute('aria-orientation')).toBe('vertical');

    const countBeforeDown = changeCount;
    await fireEvent.keyDown(tablist, { key: 'ArrowDown' });
    expect(changeCount - countBeforeDown).toBe(1);
    expect(selected).toBe('diff');

    const countBeforeUp = changeCount;
    await fireEvent.keyDown(tablist, { key: 'ArrowUp' });
    expect(changeCount - countBeforeUp).toBe(1);
    expect(selected).toBe('editor');

    // Wrap-around on the vertical axis: ArrowUp from the first tab wraps to the
    // last, ArrowDown from the last wraps back to the first.
    const countBeforeWrapStart = changeCount;
    await fireEvent.keyDown(tablist, { key: 'ArrowUp' });
    expect(changeCount - countBeforeWrapStart).toBe(1);
    expect(selected).toBe('summary');

    const countBeforeWrapEnd = changeCount;
    await fireEvent.keyDown(tablist, { key: 'ArrowDown' });
    expect(changeCount - countBeforeWrapEnd).toBe(1);
    expect(selected).toBe('editor');
  });

  test('invalid selectionMode="multiple" + variant="tablist" falls back to role="group" with pressed semantics', () => {
    const set = new SvelteSet<string>(['editor']);
    const { container } = render(Fixture, {
      props: {
        id: 'review-view',
        label: 'Review view',
        variant: 'tablist',
        selectionMode: 'multiple',
        value: set,
        options: tablistOptions,
      },
    });

    // Multiple-selection mode wins the role derivation regardless of variant,
    // so unsupported runtime variants render role="group" with aria-pressed
    // children, never role="tab".
    expect(screen.getByRole('group', { name: 'Review view' })).not.toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();

    const root = container.querySelector('.cinder-segmented-control');
    expect(root?.getAttribute('data-cinder-selection-mode')).toBe('multiple');
    expect(root?.getAttribute('data-cinder-variant')).toBe('radiogroup');

    const editor = screen.getByRole('button', { name: 'Editor' });
    expect(editor.getAttribute('aria-pressed')).toBe('true');
    expect(editor.getAttribute('aria-selected')).toBeNull();
  });

  test('detached tablist reflects data-cinder-detached so separator suppression stays scoped', () => {
    // The tablist separator-suppression CSS is scoped to
    // `:not([data-cinder-detached])`, so a detached tablist keeps the base
    // detached treatment (per-option borders, no connected-bar separators to
    // suppress). Pin the DOM contract that the suppression selector keys off:
    // a detached tablist still exposes both data attributes, so the
    // `:not([data-cinder-detached])` guard correctly excludes it.
    const { container } = render(Fixture, {
      props: {
        id: 'review-view',
        value: 'editor',
        label: 'Review view',
        variant: 'tablist',
        detached: true,
        options: tablistOptions,
      },
    });

    const root = container.querySelector('.cinder-segmented-control');
    expect(root?.getAttribute('data-cinder-variant')).toBe('tablist');
    expect(root?.getAttribute('data-cinder-detached')).toBe('');
    // Still a real tablist semantically.
    expect(screen.getByRole('tablist', { name: 'Review view' })).not.toBeNull();
  });
});

// ── Child-API regression (DOM order, dynamic add/remove) ─────────────────────

describe('SegmentedControl — child API regression', () => {
  test('segments register in DOM order regardless of registration order', async () => {
    let selected: string | undefined = 'middle';
    render(Fixture, {
      props: {
        id: 'order-test',
        get value() {
          return selected;
        },
        set value(next: string | undefined) {
          selected = next;
        },
        label: 'Order test',
        options: [
          { value: 'first', label: 'First' },
          { value: 'middle', label: 'Middle' },
          { value: 'last', label: 'Last' },
        ],
      },
    });

    const radiogroup = screen.getByRole('radiogroup');
    await fireEvent.keyDown(radiogroup, { key: 'ArrowRight' });
    expect(selected).toBe('last');
    await fireEvent.keyDown(radiogroup, { key: 'ArrowLeft' });
    await fireEvent.keyDown(radiogroup, { key: 'ArrowLeft' });
    expect(selected).toBe('first');
  });
});

describe('SegmentedControl — pressed neighbours and the focused selected pill', () => {
  test('a multiple-selection strip keeps a 2px gap so two pressed options never fuse', () => {
    const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\.cinder-segmented-control\[data-cinder-selection-mode='multiple'\]:not\(\[data-cinder-detached\]\) \{\s*gap: var\(--cinder-space-0-5\);/,
    );
  });

  test('the focus ring of a chosen option keeps the resting inset contrast edge under it', () => {
    const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\[data-cinder-current\]\s*\):is\(:focus-visible, :has\(> :focus-visible\)\) \{[^}]*box-shadow:\s*var\(\s*--_cinder-segmented-control-pill-focus-inset,\s*inset 0 0 0 var\(--cinder-border-width\)\s*var\(--_cinder-segmented-control-pill-edge, var\(--cinder-border-contrast\)\)\s*\),/s,
    );
  });
});

// ── Selected segment surface ────────────────────────────────────────────────

describe('SegmentedControl — the selected segment is a raised surface pill', () => {
  /** The declarations of every rule in the stylesheet whose selector list names `selector`. */
  async function declarationsOf(selector: string): Promise<string[]> {
    const source = await Bun.file(new URL('./segmented-control.css', import.meta.url)).text();
    const found: string[] = [];
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = (match[1] ?? '')
        .split(',')
        .map((entry) => entry.replace(/\s+/g, ' ').trim());
      if (selectors.some((entry) => entry.endsWith(selector))) found.push(match[2] ?? '');
    }
    return found;
  }

  test.each([
    '.cinder-segmented-control-option[data-cinder-selected]',
    '.cinder-segmented-control-option[data-cinder-current]',
    '.cinder-segmented-control-option[data-cinder-pressed]',
  ])('%s paints the raised surface and the default text, not an accent fill', async (selector) => {
    const declarations = await declarationsOf(selector);
    const rules = declarations.join('\n');

    expect(rules).toContain('background: var(--_cinder-segmented-control-pill);');
    expect(rules).toContain(
      'color: var(--_cinder-segmented-control-pill-label, var(--cinder-text-default));',
    );
    expect(rules).not.toContain('--cinder-accent-solid');
    expect(rules).not.toContain('--cinder-accent-contrast');
  });

  test('a focused selected segment keeps the tight ring, not the filled gap', async () => {
    const declarations = await declarationsOf(
      '.cinder-segmented-control-option[data-cinder-selected]:focus-visible',
    );
    const rules = declarations.join('\n');

    expect(rules).toContain('var(--cinder-ring-color)');
    expect(rules).not.toContain('--_cinder-focus-ring-filled-shadow');
  });
});

// ── Size on a phone ─────────────────────────────────────────────────────────

// COR-2489: on a phone the control was drawn at the coarse 44px control height, so each attached
// option was 42px tall with 12px at its sides, a 0.9 to 1 padding ratio: a tall button with thin
// side padding. It is drawn at a Button's painted height and reaches 44px through a hit area.
describe('SegmentedControl — on a coarse pointer', () => {
  const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');
  const foundation = readFileSync(
    new URL(import.meta.resolve('@lostgradient/foundation/foundation.css')),
    'utf8',
  );
  const tokens = readFileSync(
    new URL(import.meta.resolve('@lostgradient/tokens/tokens-base.css')),
    'utf8',
  );
  const rem = (source: string, property: string): number => {
    const value = new RegExp(`${property}:\\s*([\\d.]+)rem;`).exec(source)?.[1];
    expect(value, property).toBeDefined();
    return Number(value) * 16;
  };

  test('the option is drawn at the painted height, never the 44px coarse control height', () => {
    const base = [...css.matchAll(/\.cinder-segmented-control \{([^}]*)\}/g)]
      .map((match) => match[1] ?? '')
      .join('\n');
    expect(base).toContain('--_cinder-segmented-control-height: var(--_cinder-painted-height-md);');
    expect(css).not.toMatch(/--_cinder-segmented-control-height:\s*var\(--cinder-control-height/);
    // No coarse block changes a painted height. One may read it, as the Button height default does.
    const blocks = [...foundation.matchAll(/@media \((?:any-)?pointer: coarse\) \{/g)].map(
      (match) => {
        let depth = 1;
        let end = match.index + match[0].length;
        for (; depth > 0 && end < foundation.length; end += 1) {
          if (foundation[end] === '{') depth += 1;
          else if (foundation[end] === '}') depth -= 1;
        }
        return foundation.slice(match.index, end);
      },
    );
    expect(blocks.map((block) => block.slice(0, block.indexOf(' {')))).toEqual([
      '@media (pointer: coarse)',
      '@media (any-pointer: coarse)',
    ]);
    for (const block of blocks) {
      expect(block).not.toMatch(/--_cinder-painted-height-[a-z]+\s*:/);
    }

    const optionBlockSize = rem(foundation, '--_cinder-painted-height-md') - 2;
    expect(optionBlockSize).toBe(30);
    expect(optionBlockSize).not.toBe(42);
  });

  test('its side padding is wider than the space above and below its label', () => {
    const attached =
      /\[data-cinder-size='md'\]\s*\.cinder-segmented-control-option \{\s*padding-inline: var\(--cinder-space-3, 0\.75rem\);/.test(
        css,
      );
    expect(attached).toBe(true);
    const inline = rem(tokens, '--cinder-space-3');
    const label = rem(tokens, '--cinder-text-sm'); // at `line-height: 1`
    const block = (rem(foundation, '--_cinder-painted-height-md') - 2 - label) / 2;
    expect(inline / block).toBeGreaterThan(1.2);
  });

  test('a vertical or stacked option, whose hit area could not reach past its neighbours, keeps a list row’s minimum', () => {
    const flat = css.replace(/\s+/g, ' ');
    expect(flat).toContain(
      ".cinder-segmented-control[data-cinder-orientation='vertical']:not([data-cinder-detached]) .cinder-segmented-control-option {",
    );
    expect(flat).toContain(
      'min-block-size: max( calc(var(--_cinder-segmented-control-height) - 2px), var(--cinder-list-row-min-height) );',
    );
    expect(flat).toContain(
      'min-block-size: max(var(--_cinder-segmented-control-height), var(--cinder-list-row-min-height));',
    );
  });

  test('a horizontal option reaches 44px through a hit area that takes no layout space', () => {
    const coarse = css.slice(css.indexOf('@media (any-pointer: coarse)'));
    const rule = /::after \{([^}]*)\}/.exec(coarse)?.[1] ?? '';
    expect(rule).toContain('position: absolute;');
    expect(rule).toContain(
      'inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));',
    );
    // The selected tab of a tablist keeps its indicator in that pseudo-element.
    expect(coarse.slice(0, coarse.indexOf('{', coarse.indexOf('::after')))).toContain(
      '.cinder-segmented-control-option:not([data-cinder-selected])::after',
    );
  });

  test('the scroll box adds block-axis hit room only for horizontal controls under a coarse pointer', () => {
    const selector = '.cinder-segmented-control-container';
    const container = declarationsFor(css, selector);
    expect(container.get('padding')).toBe('var(--_cinder-segmented-control-ring-room)');
    expect(container.get('margin')).toBe('calc(-1 * var(--_cinder-segmented-control-ring-room))');
    expect(container.has('padding-block')).toBe(false);
    expect(container.has('margin-block')).toBe(false);

    const horizontal = atRuleDeclarationsFor(
      css,
      'media',
      '(any-pointer: coarse)',
      `${selector}:not([data-cinder-overflowing]):has( > .cinder-segmented-control[data-cinder-orientation='horizontal'] )`,
    );
    expect(horizontal.get('padding-block')).toBe('var(--_cinder-segmented-control-hit-room)');
    expect(horizontal.get('margin-block')).toBe(
      'calc(-1 * var(--_cinder-segmented-control-hit-room))',
    );
  });
});

// ── Compact spacing (COR-2794) ──────────────────────────────────────────────

describe('SegmentedControl — spacing', () => {
  const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');
  const tabs: readonly Option[] = [
    { value: 'now', label: 'Now' },
    { value: 'history', label: 'History' },
  ];
  const attachedHorizontal = (spacing: string, size: string) =>
    `.cinder-segmented-control[data-cinder-spacing='${spacing}']:not( [data-cinder-detached] )[data-cinder-orientation='horizontal'][data-cinder-size='${size}'] .cinder-segmented-control-option`;

  test('the default is carried as data-cinder-spacing="default"', () => {
    const { container } = render(Fixture, {
      props: { id: 'tabs', label: 'Tabs', options: tabs },
    });
    expect(
      container.querySelector('.cinder-segmented-control')?.getAttribute('data-cinder-spacing'),
    ).toBe('default');
  });

  test('spacing="compact" is carried as data-cinder-spacing="compact" on a radiogroup and a navigation', () => {
    const radio = render(Fixture, {
      props: { id: 'radio', label: 'Radio', options: tabs, spacing: 'compact' },
    });
    expect(
      radio.container
        .querySelector('.cinder-segmented-control')
        ?.getAttribute('data-cinder-spacing'),
    ).toBe('compact');
    radio.unmount();
    const navigation = render(Fixture, {
      props: {
        id: 'navigation',
        label: 'Navigation',
        variant: 'navigation',
        density: 'toolbar',
        spacing: 'compact',
        options: [
          { href: '/now', label: 'Now', current: true },
          { href: '/history', label: 'History' },
        ],
      },
    });
    const root = navigation.container.querySelector('nav.cinder-segmented-control');
    expect(root?.getAttribute('data-cinder-spacing')).toBe('compact');
    expect(root?.getAttribute('data-cinder-density')).toBe('toolbar');
  });

  test('the default keeps 12px inline padding on attached horizontal sm and md options', () => {
    const attached = (size: string) =>
      `.cinder-segmented-control:not( [data-cinder-detached] )[data-cinder-orientation='horizontal'][data-cinder-size='${size}'] .cinder-segmented-control-option`;
    for (const size of ['sm', 'md']) {
      expect(declarationsFor(css, attached(size)).get('padding-inline')).toBe(
        'var(--cinder-space-3, 0.75rem)',
      );
    }
  });

  test('compact pads --cinder-space-2 inline on attached horizontal sm and md options', () => {
    for (const size of ['sm', 'md']) {
      expect(declarationsFor(css, attachedHorizontal('compact', size)).get('padding-inline')).toBe(
        'var(--cinder-space-2)',
      );
    }
  });

  test('compact leaves detached, vertical and lg options on their own padding', () => {
    // Only the two attached horizontal sm and md rules name the spacing attribute, so no rule
    // reaches a detached, vertical or lg option.
    expect(css.match(/data-cinder-spacing/g)).toHaveLength(2);
    expect(declarationsFor(css, attachedHorizontal('compact', 'lg')).size).toBe(0);
  });
});

describe('SegmentedControl — disabled option face', () => {
  const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');

  test('only idle disabled options in horizontal radio and toggle controls drop to regular weight, with no chip fill', () => {
    const selector =
      ".cinder-segmented-control:not([aria-disabled='true']):not([data-cinder-variant='tablist']):not( [data-cinder-variant='navigation'] )[data-cinder-orientation='horizontal'] .cinder-segmented-control-option:is(:disabled, [aria-disabled='true']):not( [data-cinder-selected] ):not([data-cinder-current]):not([data-cinder-pressed])";

    expect(declarationsFor(css, selector).get('font-weight')).toBe('var(--cinder-font-normal)');
    expect(declarationsFor(css, selector).has('background')).toBe(false);
    expect(declarationsFor(css, '.cinder-segmented-control-option').get('background')).toBe(
      'transparent',
    );
  });

  test('individual and group-disabled options still use the disabled text token', () => {
    for (const selector of [
      '.cinder-segmented-control .cinder-segmented-control-option:disabled',
      ".cinder-segmented-control .cinder-segmented-control-option[aria-disabled='true']",
      ".cinder-segmented-control[aria-disabled='true'] .cinder-segmented-control-option",
    ]) {
      expect(declarationsFor(css, selector).get('color')).toBe(
        'var(--_cinder-segmented-control-disabled-label, var(--cinder-text-disabled))',
      );
    }
  });
});

// ── Messages under the control ──────────────────────────────────────────────

describe('SegmentedControl — description, note and error', () => {
  const choices: readonly Option[] = [
    { value: 'oauth', label: 'OAuth' },
    { value: 'bearer', label: 'Bearer token' },
  ];

  test('draws a description, a note and an error under the group and names them in aria-describedby', async () => {
    const { createRawSnippet } = await import('svelte');
    render(Fixture, {
      props: {
        id: 'sign-in',
        value: 'oauth',
        label: 'How it signs in',
        options: choices,
        rest: {
          description: 'Approve in the window.',
          note: 'Nothing was saved.',
          error: 'Could not sign in.',
          errorAction: createRawSnippet(() => ({
            render: () => '<button type="button">Try again</button>',
          })),
        },
      },
    });

    const group = screen.getByRole('radiogroup', { name: 'How it signs in' });
    expect(group.getAttribute('aria-invalid')).toBe('true');
    const described = (group.getAttribute('aria-describedby') ?? '').split(' ');
    expect(described).toHaveLength(3);
    const texts = described.map((id) => document.getElementById(id)?.textContent?.trim());
    expect(texts[0]).toBe('Approve in the window.');
    expect(texts[1]).toBe('Nothing was saved.');
    expect(texts[2]).toContain('Could not sign in.');
    expect(texts[2]).toContain('Try again');
    expect(screen.getByRole('button', { name: 'Try again' })).not.toBeNull();
  });

  test('draws nothing extra, and no aria-describedby, without them', () => {
    render(Fixture, { props: { id: 'plain', value: 'oauth', label: 'Plain', options: choices } });
    const group = screen.getByRole('radiogroup', { name: 'Plain' });
    expect(group.hasAttribute('aria-describedby')).toBe(false);
    expect(group.hasAttribute('aria-invalid')).toBe(false);
    expect(document.querySelector('.cinder-form-field')).toBeNull();
  });
});

describe('SegmentedControl — a framed control keeps to the room it has', () => {
  test('the frame around a control with a message has no minimum width, so a grid cell cannot grow it past the room', () => {
    const { container } = render(Fixture, {
      props: {
        id: 'framed',
        value: 'oauth',
        label: 'How it signs in',
        options: [{ value: 'oauth', label: 'OAuth' }],
        rest: { description: 'Approve in the window.' },
      },
    });
    const frame = container.querySelector<HTMLElement>('.cinder-form-field');
    expect(frame?.classList.contains('cinder-segmented-control-field')).toBe(true);
    // The control measures its room from the frame, which is its direct parent.
    expect(container.querySelector('.cinder-segmented-control-container')?.parentElement).toBe(
      frame,
    );
    const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');
    const rule = css.slice(css.indexOf('.cinder-segmented-control-field {'));
    expect(rule.slice(0, rule.indexOf('}'))).toContain('min-inline-size: 0;');
  });
});

describe('SegmentedControl — the stacked rows keep RadioGroup’s rhythm', () => {
  const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');

  test('a stacked row is as tall as its label line, with RadioGroup’s gap, and a 44px hit area on a coarse pointer', () => {
    const block = css.slice(css.indexOf('A stacked row is drawn at RadioGroup'));
    expect(block).toContain('gap: var(--cinder-space-2);');
    expect(block).toMatch(
      /min-block-size: calc\(\s*var\(--cinder-segmented-control-font-size, var\(--cinder-text-sm\)\) \*\s*var\(--cinder-leading-normal\)\s*\);/,
    );
    expect(block).toContain('@media (pointer: coarse)');
    expect(block).toContain('block-size: max(100%, 44px);');
  });
});

describe('SegmentedControl forced colors (pinned CSS; the media query cannot run here)', () => {
  const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');

  test('the chosen segment takes the system selection colours, so it differs from the rest', () => {
    const block = css
      .split('@media (forced-colors: active)')
      .find((section) => section.includes('background: Highlight;'));
    expect(block, 'expected a forced-colors rule for the chosen segment').toBeDefined();
    expect(block).toContain('[data-cinder-selected]');
    expect(block).toMatch(/background:\s*Highlight;/);
    expect(block).toMatch(/color:\s*HighlightText;/);
  });
});

describe('SegmentedControl — forced colors and vertical tablist alignment', () => {
  const css = readFileSync(new URL('./segmented-control.css', import.meta.url), 'utf8');

  test('forced colors give the chosen segment a system fill and an idle segment an edge', () => {
    const block = css.match(
      /@media \(forced-colors: active\) \{\s*\.cinder-segmented-control:not\(\[data-cinder-variant='tablist'\]\)[\s\S]*?\n  \}\n/,
    );
    expect(block?.[0]).toContain('background: Highlight');
    expect(block?.[0]).toContain('color: HighlightText');
    expect(block?.[0]).toContain('outline: 1px solid ButtonText');
  });

  test('a vertical tablist stretches its rows and starts every label at the same edge', () => {
    const rows = declarationsFor(
      css,
      ".cinder-segmented-control[data-cinder-variant='tablist'][data-cinder-orientation='vertical'] .cinder-segmented-control-option",
    );
    expect(rows.get('justify-content')).toBe('flex-start');
    expect(rows.get('text-align')).toBe('start');
  });
});
