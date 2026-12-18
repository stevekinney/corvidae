/// <reference lib="dom" />
import { expectSharedGroupLabelTypography } from '@lostgradient/component-tooling/test/group-label-typography.test-support.ts';
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: KeyboardShortcuts } = await import('./keyboard-shortcuts.svelte');
const { createRawSnippet } = await import('svelte');

afterEach(() => {
  cleanup();
});

const sampleGroups = [
  {
    label: 'Editing',
    shortcuts: [
      { action: 'Save document', keys: ['Ctrl', 'S'] },
      { action: 'Undo', keys: ['Ctrl', 'Z'] },
    ],
  },
  {
    label: 'Navigation',
    shortcuts: [
      { action: 'Go to top', keys: ['Home'] },
      { action: 'Go to bottom', keys: ['End'] },
    ],
  },
];

describe('KeyboardShortcuts', () => {
  test('separates shortcut rows with spacing instead of per-row rules', async () => {
    const stylesheet = await Bun.file(new URL('./keyboard-shortcuts.css', import.meta.url)).text();

    expect(stylesheet).toContain('gap: var(--cinder-space-1)');
    expect(stylesheet).not.toContain(
      '.cinder-keyboard-shortcuts__row + .cinder-keyboard-shortcuts__row',
    );
  });

  test('renders all group headings', async () => {
    const { container } = render(KeyboardShortcuts, { groups: sampleGroups });
    const headings = container.querySelectorAll('.cinder-keyboard-shortcuts__group-label');
    expect(headings.length).toBe(2);
    expect(
      Array.from(headings, (heading) => heading.classList.contains('cinder-group-label')),
    ).toEqual([true, true]);
    expectSharedGroupLabelTypography(
      await Bun.file(new URL('./keyboard-shortcuts.css', import.meta.url)).text(),
      'cinder-keyboard-shortcuts__group-label',
    );
    expect(headings[0]?.textContent).toBe('Editing');
    expect(headings[1]?.textContent).toBe('Navigation');
  });

  test('renders action labels', () => {
    const { container } = render(KeyboardShortcuts, { groups: sampleGroups });
    const actions = container.querySelectorAll('.cinder-keyboard-shortcuts__action');
    const actionTexts = Array.from(actions).map((el) => el.textContent?.trim());
    expect(actionTexts).toContain('Save document');
    expect(actionTexts).toContain('Undo');
    expect(actionTexts).toContain('Go to top');
  });

  test('renders screen-reader accessible key labels', () => {
    const { container } = render(KeyboardShortcuts, { groups: sampleGroups });
    // The sr-only spans contain the accessible combo text.
    const srLabels = container.querySelectorAll('.cinder-sr-only');
    const labelTexts = Array.from(srLabels).map((el) => el.textContent?.trim());
    expect(labelTexts).toContain('Ctrl plus S');
    expect(labelTexts).toContain('Ctrl plus Z');
  });

  test('renders custom keysLabel when provided', () => {
    const groups = [
      {
        label: 'Playback',
        shortcuts: [
          {
            action: 'Play or pause',
            keys: ['Space'],
            keysLabel: 'Space bar',
          },
        ],
      },
    ];
    const { container } = render(KeyboardShortcuts, { groups });
    const srLabels = container.querySelectorAll('.cinder-sr-only');
    const labelTexts = Array.from(srLabels).map((el) => el.textContent?.trim());
    expect(labelTexts).toContain('Space bar');
  });

  test('renders Kbd elements for each key', () => {
    const { container } = render(KeyboardShortcuts, { groups: sampleGroups });
    const kbdElements = container.querySelectorAll('kbd');
    // Ctrl, S, Ctrl, Z, Home, End = 6 kbd elements
    expect(kbdElements.length).toBe(6);
  });

  test('renders optional heading when provided', () => {
    const { container } = render(KeyboardShortcuts, {
      groups: sampleGroups,
      heading: 'Keyboard Shortcuts',
    });
    const heading = container.querySelector('.cinder-keyboard-shortcuts__heading');
    expect(heading?.textContent).toBe('Keyboard Shortcuts');
  });

  test('does not render heading element when not provided', () => {
    const { container } = render(KeyboardShortcuts, { groups: sampleGroups });
    expect(container.querySelector('.cinder-keyboard-shortcuts__heading')).toBeNull();
  });

  test('each group section has aria-labelledby pointing to its heading', () => {
    const { container } = render(KeyboardShortcuts, { groups: sampleGroups });
    const sections = container.querySelectorAll('section.cinder-keyboard-shortcuts__group');
    for (const section of sections) {
      const labelledBy = section.getAttribute('aria-labelledby');
      expect(labelledBy).not.toBeNull();
      // CSS.escape the id — $props.id() can contain characters that need
      // escaping in a selector (otherwise the query can break/flap).
      const referencedElement = container.querySelector(`#${CSS.escape(labelledBy ?? '')}`);
      expect(referencedElement).not.toBeNull();
    }
  });

  test('applies custom class', () => {
    const { container } = render(KeyboardShortcuts, {
      groups: sampleGroups,
      class: 'my-shortcuts',
    });
    const root = container.querySelector('.cinder-keyboard-shortcuts');
    expect(root?.classList.contains('my-shortcuts')).toBe(true);
  });

  test('renders separator between keys in a combo', () => {
    const { container } = render(KeyboardShortcuts, { groups: sampleGroups });
    const separators = container.querySelectorAll('.cinder-keyboard-shortcuts__separator');
    // Each 2-key combo has 1 separator: Ctrl+S, Ctrl+Z = 2 separators
    expect(separators.length).toBeGreaterThanOrEqual(2);
  });

  test('renders with empty groups array without error', () => {
    const { container } = render(KeyboardShortcuts, { groups: [] });
    expect(container.querySelector('.cinder-keyboard-shortcuts')).not.toBeNull();
  });

  test('duplicate group labels get unique heading ids (aria-labelledby stays valid)', () => {
    const { container } = render(KeyboardShortcuts, {
      groups: [
        { label: 'General', shortcuts: [{ action: 'Save', keys: ['Ctrl', 'S'] }] },
        { label: 'General', shortcuts: [{ action: 'Open', keys: ['Ctrl', 'O'] }] },
      ],
    });
    const headings = [
      ...container.querySelectorAll<HTMLElement>('.cinder-keyboard-shortcuts__group-label'),
    ];
    const ids = headings.map((h) => h.id);
    expect(ids.length).toBe(2);
    expect(new Set(ids).size).toBe(2); // distinct ids despite identical labels
    const sections = [...container.querySelectorAll('.cinder-keyboard-shortcuts__group')];
    for (const section of sections) {
      expect(ids).toContain(section.getAttribute('aria-labelledby') ?? '');
    }
  });

  test('duplicate shortcut actions within a group render distinct rows', () => {
    const { container } = render(KeyboardShortcuts, {
      groups: [
        {
          label: 'Editing',
          shortcuts: [
            { action: 'Cycle', keys: ['Tab'] },
            { action: 'Cycle', keys: ['Shift', 'Tab'] },
          ],
        },
      ],
    });
    expect(container.querySelectorAll('.cinder-keyboard-shortcuts__row').length).toBe(2);
  });

  test('renders the children snippet inside the intro container', () => {
    const introSnippet = createRawSnippet(() => ({
      render: () => '<p>Press <strong>?</strong> anytime to view this list.</p>',
    }));
    const { container } = render(KeyboardShortcuts, {
      groups: sampleGroups,
      children: introSnippet,
    });
    const intro = container.querySelector('.cinder-keyboard-shortcuts__intro');
    expect(intro).not.toBeNull();
    expect(intro?.textContent).toBe('Press ? anytime to view this list.');
  });
});

describe('KeyboardShortcuts key tokens', () => {
  const tokenGroups = [
    {
      label: 'General',
      shortcuts: [
        { action: 'Open command palette', keys: ['mod', 'K'] },
        { action: 'Go back', keys: ['Alt', 'left'] },
      ],
    },
  ];

  function platformIs(platform: string): void {
    Object.defineProperty(globalThis.navigator, 'platform', {
      value: platform,
      configurable: true,
    });
    Object.defineProperty(globalThis.navigator, 'userAgentData', {
      value: undefined,
      configurable: true,
    });
  }

  test('on an Apple platform mod draws Command and speaks it', async () => {
    platformIs('MacIntel');
    const { container } = render(KeyboardShortcuts, { groups: tokenGroups });
    await Promise.resolve();
    expect(container.querySelector('kbd')?.textContent?.trim()).toBe('⌘');
    expect(container.querySelector('.cinder-sr-only')?.textContent).toBe('Command plus K');
  });

  test('mod and arrow names draw platform glyphs and derive the spoken label', () => {
    platformIs('Linux x86_64');
    const { container } = render(KeyboardShortcuts, { groups: tokenGroups });
    const chips = Array.from(container.querySelectorAll('kbd')).map((chip) => chip.textContent);
    // An arrow is drawn as an icon, so its chip has no text and names its direction instead.
    expect(chips.map((text) => text?.trim())).toEqual(['Ctrl', 'K', 'Alt', '']);
    const arrowChip = container.querySelector('kbd[data-cinder-arrow]');
    expect(arrowChip?.getAttribute('data-cinder-arrow')).toBe('left');
    expect(arrowChip?.querySelector('svg.cinder-kbd__arrow')).not.toBeNull();
    const spoken = Array.from(container.querySelectorAll('.cinder-sr-only')).map(
      (node) => node.textContent,
    );
    expect(spoken).toEqual(['Control plus K', 'Alt plus Left arrow']);
  });

  test('a literal key and an explicit keysLabel are left as written', () => {
    const { container } = render(KeyboardShortcuts, {
      groups: [
        { label: 'G', shortcuts: [{ action: 'Save', keys: ['Ctrl', 'S'], keysLabel: 'Custom' }] },
      ],
    });
    expect(container.querySelector('.cinder-sr-only')?.textContent).toBe('Custom');
    expect(container.querySelector('kbd')?.textContent?.trim()).toBe('Ctrl');
  });
});

describe('KeyboardShortcuts row padding', () => {
  test('a row keeps a clear step of padding inside the list border', async () => {
    const { readFileSync } = await import('node:fs');
    const { declarationsFor } = await import('@lostgradient/component-tooling/test/css.ts');
    const css = readFileSync(new URL('./keyboard-shortcuts.css', import.meta.url), 'utf8');
    expect(declarationsFor(css, '.cinder-keyboard-shortcuts__row').get('padding')).toBe(
      'var(--cinder-space-2) var(--cinder-space-3)',
    );
  });
});
