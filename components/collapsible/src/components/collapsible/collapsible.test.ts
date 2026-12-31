/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';
import type { CollapsibleTriggerState } from './collapsible.types.ts';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');

beforeEach(() => {
  document.body.replaceChildren();
});

// Unmount renders between tests; shared document.body otherwise leaks activeElement/nodes.
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});
const { default: Collapsible } = await import('./collapsible.svelte');
const { default: BindableHarness } = await import('./collapsible-bindable-harness.svelte');
const { default: SnippetTriggerHarness } =
  await import('./collapsible-snippet-trigger-harness.svelte');
const { default: OpenPropHarness } = await import('./collapsible-open-prop-harness.svelte');
const { default: NestedHarness } = await import('./collapsible-nested-harness.svelte');
const { createRawSnippet } = await import('svelte');

function bodySnippet(text = 'panel body') {
  return createRawSnippet(() => ({
    render: () => `<p>${text}</p>`,
  }));
}

function iconSnippet(label = 'Brand mark') {
  return createRawSnippet(() => ({
    render: () => `<svg data-testid="leading-icon"><title>${label}</title></svg>`,
  }));
}

function trigger(container: HTMLElement): HTMLElement {
  const summary = container.querySelector<HTMLElement>('summary.cinder-collapsible__trigger');
  if (summary === null) throw new Error('Expected Collapsible trigger to render.');
  return summary;
}

function isOpen(container: HTMLElement): boolean {
  return container.querySelector('details')?.open === true;
}

test('expanded trigger clears its bottom radii at the panel seam', async () => {
  const css = await Bun.file(new URL('./collapsible.css', import.meta.url)).text();
  const expandedTriggerBlock =
    css.match(
      /\.cinder-collapsible\[data-cinder-expanded\]\s*>\s*\.cinder-collapsible__trigger\s*\{[^}]*\}/,
    )?.[0] ?? '';

  expect(expandedTriggerBlock).toContain('border-bottom-left-radius: 0');
  expect(expandedTriggerBlock).toContain('border-bottom-right-radius: 0');
});

test('applies a custom class to the trigger label wrapper', () => {
  const { container } = render(Collapsible, {
    trigger: 'Toggle me',
    labelClass: 'custom-label',
    children: bodySnippet(),
  });

  expect(container.querySelector('.cinder-collapsible__label.custom-label')?.textContent).toBe(
    'Toggle me',
  );
});

test('renders a decorative leadingIcon in the resting trigger layout', () => {
  const { container } = render(Collapsible, {
    trigger: 'Details',
    triggerClass: 'custom-trigger',
    leadingIcon: iconSnippet(),
    children: bodySnippet(),
  });

  const root = container.querySelector('.cinder-collapsible');
  const button = trigger(container);
  const icon = container.querySelector('.cinder-collapsible__leading-icon');

  expect(root?.classList.contains('cinder-collapsible')).toBe(true);
  expect(button.classList.contains('custom-trigger')).toBe(true);
  expect(icon?.getAttribute('aria-hidden')).toBe('true');
  expect(icon?.querySelector('[data-testid="leading-icon"] title')?.textContent).toBe('Brand mark');
  expect(container.querySelector('.cinder-collapsible__label')?.textContent).toContain('Details');
  expect(container.querySelector('[data-cinder-expanded]')).toBeNull();
});

test('rounded panel preserves overflow from public children', async () => {
  const css = await Bun.file(new URL('./collapsible.css', import.meta.url)).text();
  const rootBlock = css.match(/\.cinder-collapsible\s*\{[^}]*\}/)?.[0] ?? '';
  const panelInnerBlock = css.match(/\.cinder-collapsible__panel-inner\s*\{[^}]*\}/)?.[0] ?? '';

  expect(rootBlock).not.toContain('overflow: hidden');
  expect(panelInnerBlock).toContain('border-bottom-left-radius: var(--cinder-radius-md)');
  expect(panelInnerBlock).toContain('border-bottom-right-radius: var(--cinder-radius-md)');
});

/** The panel a person can see: the one inside an open `<details>`. */
function panel(container: HTMLElement): HTMLElement | null {
  return container.querySelector('details[open] > .cinder-collapsible__panel');
}

function triggerLabel(container: HTMLElement): HTMLElement | null {
  return container.querySelector('.cinder-collapsible__label > span[id]');
}

describe('Collapsible (uncontrolled)', () => {
  test('panel is absent initially and renders after clicking the trigger', async () => {
    const { container } = render(Collapsible, {
      trigger: 'Toggle me',
      children: bodySnippet(),
    });

    expect(panel(container)).toBeNull();
    expect(isOpen(container)).toBe(false);

    await fireEvent.click(trigger(container));

    expect(panel(container)).not.toBeNull();
    expect(panel(container)?.textContent).toContain('panel body');
    expect(isOpen(container)).toBe(true);
  });

  test('open panel wires aria-controls, region role, and aria-labelledby', async () => {
    const { container } = render(Collapsible, { trigger: 'Toggle', children: bodySnippet() });

    await fireEvent.click(trigger(container));

    const button = trigger(container);
    const region = panel(container);
    expect(region).not.toBeNull();
    expect(region?.getAttribute('role')).toBe('region');
    expect(button.getAttribute('aria-controls')).toBe(region?.getAttribute('id') ?? null);
    expect(region?.getAttribute('aria-labelledby')).toBe(
      triggerLabel(container)?.getAttribute('id') ?? null,
    );
  });

  test('omits aria-controls while closed so the reference never dangles', async () => {
    // A lazy panel is removed from the DOM when closed (the {#if} has no Transition
    // layer keeping it mounted). aria-controls={open ? panelId : undefined} must
    // therefore drop the attribute entirely when closed — pointing aria-controls
    // at a non-existent id is an invalid ARIA reference. This component is the
    // sole owner of that behavior since the Transition removal (bbb08520, #253).
    const { container } = render(Collapsible, {
      trigger: 'Toggle',
      lazy: true,
      children: bodySnippet(),
    });

    // Closed by default: no panel in the DOM, no aria-controls on the trigger.
    expect(panel(container)).toBeNull();
    expect(trigger(container).hasAttribute('aria-controls')).toBe(false);

    // Open → aria-controls appears and resolves to the live panel id.
    await fireEvent.click(trigger(container));
    const openPanelId = panel(container)?.getAttribute('id') ?? null;
    expect(openPanelId).not.toBeNull();
    expect(trigger(container).getAttribute('aria-controls')).toBe(openPanelId);

    // Close again → the panel unmounts and aria-controls is dropped, not left
    // pointing at the now-absent panel.
    await fireEvent.click(trigger(container));
    expect(panel(container)).toBeNull();
    expect(trigger(container).hasAttribute('aria-controls')).toBe(false);
  });

  test('renders initially open when open=true and toggles closed on click', async () => {
    const { container } = render(Collapsible, {
      trigger: 'Toggle',
      open: true,
      children: bodySnippet(),
    });

    expect(panel(container)).not.toBeNull();

    await fireEvent.click(trigger(container));

    expect(panel(container)).toBeNull();
  });

  test('rapid open→close→open settles to the final state', async () => {
    // Interrupting the slide transition cancels the in-flight animation. The
    // panel's presence must reflect the last toggle, not a stale animation that
    // resolved after being cancelled.
    const { container } = render(Collapsible, { trigger: 'Toggle', children: bodySnippet() });

    await fireEvent.click(trigger(container)); // open
    await fireEvent.click(trigger(container)); // close
    await fireEvent.click(trigger(container)); // open

    expect(panel(container)).not.toBeNull();
    expect(isOpen(container)).toBe(true);
  });

  test('unmounting an open animated panel owns transition cancellation cleanly', async () => {
    const { container, unmount } = render(Collapsible, {
      trigger: 'Toggle',
      children: bodySnippet(),
    });

    await fireEvent.click(trigger(container));
    expect(panel(container)).not.toBeNull();

    unmount();
  });
});

describe('Collapsible (controlled)', () => {
  test('onOpenChange fires with the next state on each click', async () => {
    const onOpenChange = mock(() => {});
    const { container } = render(Collapsible, {
      trigger: 'Toggle',
      open: false,
      onOpenChange,
      children: bodySnippet(),
    });

    await fireEvent.click(trigger(container));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(panel(container)).not.toBeNull();

    await fireEvent.click(trigger(container));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(panel(container)).toBeNull();
  });

  test('bind:open is two-way: trigger updates parent, parent updates panel', async () => {
    const { container, getByTestId } = render(BindableHarness);

    expect(getByTestId('open-readout').textContent).toBe('closed');
    expect(panel(container)).toBeNull();

    // Panel-driven: clicking the trigger flows up to the parent's state.
    await fireEvent.click(trigger(container));
    expect(getByTestId('open-readout').textContent).toBe('open');
    expect(panel(container)).not.toBeNull();

    // Parent-driven: the external button flows down into the panel.
    await fireEvent.click(getByTestId('external-toggle'));
    expect(getByTestId('open-readout').textContent).toBe('closed');
    expect(panel(container)).toBeNull();
  });

  test('open prop updates from parent keep panel state in sync', async () => {
    const { container, getByTestId } = render(OpenPropHarness);

    expect(panel(container)).toBeNull();

    await fireEvent.click(getByTestId('parent-open'));
    expect(panel(container)).not.toBeNull();

    await fireEvent.click(getByTestId('parent-close'));
    expect(panel(container)).toBeNull();

    await fireEvent.click(trigger(container));
    expect(panel(container)).not.toBeNull();
  });
});

describe('Collapsible disabled', () => {
  test('a disabled trigger is aria-disabled, out of the tab order, and does not toggle', async () => {
    const onOpenChange = mock(() => {});
    const { container } = render(Collapsible, {
      trigger: 'Toggle',
      disabled: true,
      onOpenChange,
      children: bodySnippet(),
    });

    const button = trigger(container);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('tabindex')).toBe('-1');

    await fireEvent.click(button);

    expect(panel(container)).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe('Collapsible trigger forms', () => {
  test('string trigger renders its label', () => {
    const { container } = render(Collapsible, { trigger: 'Plain label', children: bodySnippet() });

    expect(trigger(container).textContent).toContain('Plain label');
  });

  test('snippet trigger renders its content', () => {
    const triggerSnippet = createRawSnippet(
      (state: () => { open: boolean; disabled: boolean }) => ({
        render: () => `<span>${state().open ? 'Hide' : 'Show'}</span>`,
      }),
    );

    const { container } = render(Collapsible, {
      trigger: triggerSnippet,
      children: bodySnippet(),
    });

    expect(trigger(container).textContent).toContain('Show');
  });

  test('snippet trigger re-renders reactively on toggle', async () => {
    // A real `{#snippet}` (not createRawSnippet, which renders once) is needed
    // to prove the label reacts to the `{ open }` state it receives.
    const { container } = render(SnippetTriggerHarness);

    expect(trigger(container).textContent).toContain('Show');

    await fireEvent.click(trigger(container));
    expect(trigger(container).textContent).toContain('Hide');
  });

  test('forwards a static triggerAriaLabel to the trigger button', () => {
    const { container } = render(Collapsible, {
      trigger: 'Visible label',
      triggerAriaLabel: 'Screen reader label',
      children: bodySnippet(),
    });

    expect(trigger(container).getAttribute('aria-label')).toBe('Screen reader label');
  });

  test('triggerAriaLabel function re-renders reactively on toggle', async () => {
    const { container } = render(Collapsible, {
      trigger: 'Visible label',
      triggerAriaLabel: ({ open }: CollapsibleTriggerState) =>
        open ? 'Collapse details' : 'Expand details',
      children: bodySnippet(),
    });

    expect(trigger(container).getAttribute('aria-label')).toBe('Expand details');

    await fireEvent.click(trigger(container));
    expect(trigger(container).getAttribute('aria-label')).toBe('Collapse details');
  });

  test('omits trigger aria-label when triggerAriaLabel resolves to whitespace', async () => {
    const { container } = render(Collapsible, {
      trigger: 'Visible label',
      triggerAriaLabel: ({ open }: CollapsibleTriggerState) => (open ? ' ' : '   '),
      children: bodySnippet(),
    });

    expect(trigger(container).hasAttribute('aria-label')).toBe(false);

    await fireEvent.click(trigger(container));
    expect(trigger(container).hasAttribute('aria-label')).toBe(false);
  });
});

describe('Collapsible keyboard semantics', () => {
  // happy-dom does not synthesize a click from keydown on a native <summary>,
  // so we assert the trigger is a real enabled summary — native Enter/Space
  // activation is the browser's responsibility. The keydown fires without error.
  test('trigger is a native enabled summary', async () => {
    const { container } = render(Collapsible, { trigger: 'Toggle', children: bodySnippet() });
    const button = trigger(container);

    expect(button.tagName).toBe('SUMMARY');
    expect(button.hasAttribute('aria-disabled')).toBe(false);
    expect(button.hasAttribute('tabindex')).toBe(false);
    expect(isOpen(container)).toBe(false);

    await fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' });
    await fireEvent.keyDown(button, { key: ' ', code: 'Space' });

    // No manual onkeydown handler exists: keydown alone must not toggle (a real
    // browser activates via the synthesized click, which happy-dom omits). This
    // guards against a future regression that adds a keydown-only toggle.
    expect(panel(container)).toBeNull();
  });
});

describe('Collapsible root', () => {
  test('reflects expanded and disabled data attributes', async () => {
    const { container } = render(Collapsible, {
      trigger: 'Toggle',
      disabled: true,
      children: bodySnippet(),
    });
    const root = container.querySelector('.cinder-collapsible');

    expect(root?.hasAttribute('data-cinder-expanded')).toBe(false);
    expect(root?.hasAttribute('data-cinder-disabled')).toBe(true);
  });

  test('merges class and forwards rest props onto the root', () => {
    const { container } = render(Collapsible, {
      trigger: 'Toggle',
      class: 'extra-class',
      'data-testid': 'collapsible-root',
      children: bodySnippet(),
    });
    const root = container.querySelector('.cinder-collapsible');

    expect(root?.classList.contains('extra-class')).toBe(true);
    expect(root?.getAttribute('data-testid')).toBe('collapsible-root');
  });
});

describe('Collapsible nested in a Collapsible', () => {
  test('is flat by default, with the outer one keeping its frame', () => {
    const { container } = render(NestedHarness, {});
    const [outer, inner] = [...container.querySelectorAll('.cinder-collapsible')];

    expect(outer?.hasAttribute('data-cinder-variant')).toBe(false);
    expect(inner?.getAttribute('data-cinder-variant')).toBe('flat');
  });

  test('framed keeps the frame of the nested one', () => {
    const { container } = render(NestedHarness, { framed: true });
    const inner = container.querySelectorAll('.cinder-collapsible')[1];

    expect(inner?.hasAttribute('data-cinder-variant')).toBe(false);
  });

  test('a Collapsible that is not nested ignores framed', () => {
    const { container } = render(Collapsible, {
      trigger: 'Details',
      children: bodySnippet(),
      framed: false,
    });

    expect(
      container.querySelector('.cinder-collapsible')?.hasAttribute('data-cinder-variant'),
    ).toBe(false);
  });
});

describe('Collapsible variant', () => {
  test('the default variant sets no variant attribute', () => {
    const { container } = render(Collapsible, { trigger: 'Details', children: bodySnippet() });
    expect(
      container.querySelector('.cinder-collapsible')?.hasAttribute('data-cinder-variant'),
    ).toBe(false);
  });

  test("variant='flat' marks the root and its rules remove the border and the raised trigger", async () => {
    const css = await Bun.file(new URL('./collapsible.css', import.meta.url)).text();
    const { container } = render(Collapsible, {
      trigger: 'Details',
      children: bodySnippet(),
      variant: 'flat',
    });
    expect(
      container.querySelector('.cinder-collapsible')?.getAttribute('data-cinder-variant'),
    ).toBe('flat');
    const flat = ".cinder-collapsible[data-cinder-variant='flat']";
    const root = declarationsFor(css, flat);
    expect(root.get('border')).toBe('0');
    expect(root.get('background')).toBe('transparent');
    const triggerRule = declarationsFor(css, `${flat} > .cinder-collapsible__trigger`);
    expect(triggerRule.get('background')).toBe('transparent');
    expect(triggerRule.get('padding')).toBe('var(--cinder-space-2) 0');
    const label = declarationsFor(
      css,
      `${flat} > .cinder-collapsible__trigger > .cinder-collapsible__label`,
    );
    expect(label.get('font-weight')).toBe(
      'var(--cinder-collapsible-label-font-weight, var(--cinder-font-semibold))',
    );
    const panel = declarationsFor(
      css,
      `${flat} > .cinder-collapsible__panel > .cinder-collapsible__panel-inner`,
    );
    expect(panel.get('padding')).toBe('var(--cinder-space-2) 0 var(--cinder-space-3)');
    expect(panel.get('background')).toBe('transparent');
  });

  test('the chevron is at the end by default, and before the label for chevron="start"', async () => {
    const css = await Bun.file(new URL('./collapsible.css', import.meta.url)).text();
    const end = render(Collapsible, { trigger: 'Details', children: bodySnippet() });
    const endRoot = end.container.querySelector('.cinder-collapsible');
    expect(endRoot?.hasAttribute('data-cinder-chevron')).toBe(false);
    expect(
      trigger(end.container).lastElementChild?.classList.contains('cinder-collapsible__chevron'),
    ).toBe(true);
    cleanup();

    const start = render(Collapsible, {
      trigger: 'Details',
      children: bodySnippet(),
      chevron: 'start',
      animated: false,
    });
    expect(
      start.container.querySelector('.cinder-collapsible')?.getAttribute('data-cinder-chevron'),
    ).toBe('start');
    const row = trigger(start.container);
    expect(row.firstElementChild?.classList.contains('cinder-collapsible__chevron')).toBe(true);
    expect(row.querySelectorAll('.cinder-collapsible__chevron')).toHaveLength(1);
    // Closed it points right, and opened it points down.
    const closed = declarationsFor(
      css,
      ".cinder-collapsible[data-cinder-chevron='start'] > .cinder-collapsible__trigger > .cinder-collapsible__chevron > path",
    );
    expect(closed.get('transform')).toBe('rotate(-90deg)');
    const opened = declarationsFor(
      css,
      ".cinder-collapsible[data-cinder-chevron='start'][data-cinder-expanded] > .cinder-collapsible__trigger > .cinder-collapsible__chevron > path",
    );
    expect(opened.get('transform')).toBe('rotate(0deg)');
    await fireEvent.click(row);
    expect(isOpen(start.container)).toBe(true);
  });

  test('flat keeps the toggle behavior', async () => {
    const { container } = render(Collapsible, {
      trigger: 'Details',
      children: bodySnippet(),
      variant: 'flat',
      animated: false,
    });
    expect(isOpen(container)).toBe(false);
    await fireEvent.click(trigger(container));
    expect(isOpen(container)).toBe(true);
  });
});

describe('Collapsible disabled trigger', () => {
  test('the disabled label takes the trigger colour instead of the shared label colour', async () => {
    const css = await Bun.file(new URL('./collapsible.css', import.meta.url)).text();
    const rule = declarationsFor(
      css,
      ".cinder-collapsible__trigger[aria-disabled='true'] > .cinder-collapsible__label",
    );
    expect(rule.get('color')).toBe('inherit');
    expect(
      declarationsFor(css, ".cinder-collapsible__trigger[aria-disabled='true']").get('color'),
    ).toBe('var(--cinder-text-disabled)');
  });
});

describe('Collapsible flat variant at a narrow width', () => {
  test('the narrow trigger keeps its own box and draws its ring as an outline, so nothing overflows', async () => {
    // A trigger pulled outward by a negative margin reached past the Collapsible's end edge and
    // made narrow columns scroll sideways. The trigger now keeps its box, and the focus ring is an
    // outline on a layer inside it, which paints without taking room.
    const css = await Bun.file(new URL('./collapsible.css', import.meta.url)).text();
    const rule = css.match(
      /@container \(width < 640px\) \{\s*\.cinder-collapsible\[data-cinder-variant='flat'\] > \.cinder-collapsible__trigger \{([^}]*)\}/,
    )?.[1];
    expect(rule).toContain('position: relative');
    expect(rule).not.toMatch(/margin-inline|inline-size/);
    const ring = css.match(/> \.cinder-collapsible__trigger:focus-visible::after \{([^}]*)\}/)?.[1];
    expect(ring).toContain('outline: var(--cinder-ring-width) solid var(--cinder-ring-color)');
    expect(ring).toContain('inset-inline: 0');
  });
});
