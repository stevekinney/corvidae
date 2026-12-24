/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: Toggle } = await import('./toggle.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function switchOf(container: HTMLElement): HTMLInputElement {
  return requiredInstance(container.querySelector('input[role="switch"]'), HTMLInputElement);
}

describe('Toggle read-only and description (row 72r)', () => {
  test('a read-only switch is focusable, announced as read-only, and ignores a press', async () => {
    const onCheckedChange = mock();
    const { container } = render(Toggle, {
      props: {
        id: 'schedule-active',
        label: 'Active',
        checked: true,
        readonly: true,
        onCheckedChange,
      },
    });
    const button = switchOf(container);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-readonly')).toBe('true');
    expect(button.checked).toBe(true);
    button.focus();
    expect(document.activeElement).toBe(button);
    await fireEvent.click(button);
    expect(button.checked).toBe(true);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  test('a press on the label of a read-only switch changes nothing either', async () => {
    const onCheckedChange = mock();
    const { container } = render(Toggle, {
      props: {
        id: 'schedule-label',
        label: 'Active',
        checked: false,
        readonly: true,
        onCheckedChange,
      },
    });
    await fireEvent.click(
      requiredInstance(container.querySelector('.cinder-toggle-field__label'), HTMLElement),
    );
    expect(switchOf(container).checked).toBe(false);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  test('a switch that is not read-only does not announce aria-readonly', () => {
    const { container } = render(Toggle, {
      props: { id: 'plain', label: 'Active', checked: true },
    });
    expect(switchOf(container).hasAttribute('aria-readonly')).toBe(false);
  });

  test('a read-only switch still submits its value with a native form', () => {
    const { container } = render(Toggle, {
      props: { id: 'submitted', label: 'Active', checked: true, readonly: true, name: 'active' },
    });
    const hidden = requiredInstance(
      container.querySelector('input[type="checkbox"]'),
      HTMLInputElement,
    );
    expect(hidden.checked).toBe(true);
    expect(hidden.disabled).toBe(false);
  });

  test('the description is visible and describes the switch', () => {
    const { container } = render(Toggle, {
      props: {
        id: 'file-defined',
        label: 'Active',
        checked: true,
        readonly: true,
        description: 'Defined in workflows/release-notes.json',
      },
    });
    const description = requiredInstance(
      container.querySelector('.cinder-toggle-field__description'),
      HTMLElement,
    );
    expect(description.textContent).toBe('Defined in workflows/release-notes.json');
    expect(switchOf(container).getAttribute('aria-describedby')).toBe(description.id);
  });

  test('without a description the switch has no aria-describedby', () => {
    const { container } = render(Toggle, {
      props: { id: 'bare', label: 'Active', checked: false },
    });
    expect(switchOf(container).hasAttribute('aria-describedby')).toBe(false);
    expect(container.querySelector('.cinder-toggle-field__description')).toBeNull();
  });

  test('a read-only switch that is on is drawn in a muted accent, at rest and on hover (row 72r)', async () => {
    const css = await Bun.file(new URL('./toggle.css', import.meta.url)).text();
    const muted = css.indexOf('[data-cinder-readonly]:has(> :checked),');
    expect(muted).toBeGreaterThan(-1);
    const block = css.slice(muted, css.indexOf('}', muted));
    expect(block).toContain('[data-cinder-readonly]:has(> :checked):hover');
    expect(block).toContain('background-color: var(--_cinder-toggle-track-readonly)');
    expect(css).toMatch(
      /--_cinder-toggle-track-readonly: color-mix\(\s*in oklch,\s*var\(--cinder-accent-solid\)/,
    );
    // Not the full accent an editable switch uses, but softened only a little: a track mixed 45%
    // toward the surface measured 2.37:1 against it, under the 3:1 an enabled control needs.
    expect(block).not.toContain('var(--cinder-accent-solid)');
    expect(css).toMatch(/var\(--cinder-surface\) 12%/);
  });
});

describe('Toggle read-only lock', () => {
  test('a read-only switch draws a lock in its thumb; an ordinary and a disabled one do not', () => {
    const readonly = render(Toggle, { props: { id: 'locked', label: 'Active', readonly: true } });
    expect(readonly.container.querySelector('.cinder-toggle__thumb svg')).not.toBeNull();
    cleanup();
    const ordinary = render(Toggle, { props: { id: 'plain', label: 'Active' } });
    expect(ordinary.container.querySelector('.cinder-toggle__thumb svg')).toBeNull();
    cleanup();
    const disabled = render(Toggle, { props: { id: 'off', label: 'Active', disabled: true } });
    expect(disabled.container.querySelector('.cinder-toggle__thumb svg')).toBeNull();
  });
});

describe('Toggle disabled and inert track', () => {
  // A disabled or inert switch used to keep the full accent track under a grey filter, so it read as
  // live. The track takes the disabled tokens, on or off, and a pending switch keeps its colour.
  test('repaints the track with the disabled tokens, on and off, never for a pending switch', async () => {
    const css = await Bun.file(new URL('./toggle.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-toggle:has\(> :disabled\):not\(\[data-cinder-server-locked\]\):not\(\[data-cinder-pending\]\),[^{]*\{[^}]*background-color:\s*var\(--cinder-fill-disabled\);/,
    );
    // The off track is not the disabled control surface (it equals the page in dark), and the on
    // track is a step past the off one.
    expect(css).not.toMatch(
      /\.cinder-toggle:has\(> :disabled\):not\(\[data-cinder-server-locked\]\):not\(\[data-cinder-pending\]\),[^{]*\{[^}]*background-color:\s*var\(--cinder-control-background-disabled\)/,
    );
    expect(css).toMatch(
      /\.cinder-toggle:has\(> :checked\):has\(> :disabled\):not\(\[data-cinder-server-locked\]\):not\(\s*\[data-cinder-pending\]\s*\),[^{]*\{[^}]*background-color:\s*color-mix\([^;]*--cinder-text-disabled/,
    );
    const { container } = render(Toggle, {
      props: { id: 'locked', label: 'Active', disabled: true },
    });
    expect(switchOf(container).disabled).toBe(true);
  });
});

describe('Toggle label type', () => {
  // The inline label is the answer a switch gives, so it matches a Checkbox's option label: body
  // size in regular weight, not the 12px bold of supporting text (Loupe round 4).
  test('draws the label at body size in regular weight', async () => {
    const css = await Bun.file(new URL('./toggle.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-toggle-field__label,\s*\.cinder-toggle-field__state\s*\{[^}]*font-size:\s*var\(--cinder-text-sm\);[^}]*font-weight:\s*var\(--cinder-font-normal\);/,
    );
  });
});
