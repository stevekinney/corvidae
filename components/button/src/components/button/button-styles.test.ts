import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { CONTROL_SIZE_NAMES } from '@lostgradient/foundation/_internal/control-size-names.ts';
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';
import type { ButtonVariant } from './button.types.ts';
setupHappyDom();
const { cleanup, render } = await import('@testing-library/svelte');
const { default: Button } = await import('./button.svelte');
afterEach(cleanup);

function readTokenSource(): string {
  return readFileSync(new URL(import.meta.resolve('@lostgradient/tokens/tokens-base.css')), 'utf8');
}

function readButtonSource(): string {
  return readFileSync(new URL('./button.css', import.meta.url), 'utf8');
}

function readRemTokenValue(source: string, name: string): number {
  const literalMatch = new RegExp(`--${name}: (?<value>\\d+(?:\\.\\d+)?)rem;`).exec(source);
  if (literalMatch?.groups?.['value']) return Number.parseFloat(literalMatch.groups['value']);
  const aliasMatch = new RegExp(`--${name}: var\\(--(?<alias>[\\w-]+)\\)`).exec(source);
  const alias = aliasMatch?.groups?.['alias'];
  if (alias) return readRemTokenValue(source, alias);
  throw new Error(`Missing or unresolvable rem-valued token for ${name}`);
}

function readButtonHeightToken(size: 'xs' | 'sm' | 'md' | 'lg'): number {
  return readRemTokenValue(readTokenSource(), `cinder-button-height-${size}`);
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function readCssRuleBlock(source: string, selector: string): string {
  const match = new RegExp(`${escapeForRegExp(selector)}\\s*\\{(?<block>[^}]*)\\}`).exec(source);
  const block = match?.groups?.['block'];
  if (block === undefined) {
    throw new Error(`Missing CSS selector: ${selector}`);
  }
  return block;
}

function readCssRuleBlocks(source: string, selector: string): string[] {
  return Array.from(
    source.matchAll(new RegExp(`${escapeForRegExp(selector)}\\s*\\{(?<block>[^}]*)\\}`, 'g')),
    (match) => match.groups?.['block'] ?? '',
  );
}

function expectDeclaration(block: string, property: string, value: string): void {
  expect(block).toContain(`${property}: ${value};`);
}

function expectColorMixBackgroundHasFallback(block: string): void {
  const declarations = block
    .split(';')
    .map((declaration) => declaration.trim())
    .filter(Boolean);
  const colorMixIndex = declarations.findIndex(
    (declaration) => declaration.startsWith('background:') && declaration.includes('color-mix('),
  );
  expect(colorMixIndex).toBeGreaterThan(0);
  const previousDeclaration = declarations[colorMixIndex - 1];
  expect(previousDeclaration).toStartWith('background:');
  expect(previousDeclaration).not.toContain('transparent');
}

describe('Button sizes', () => {
  test('the size ladder stops at lg', () => {
    expect(readTokenSource()).not.toContain('--cinder-button-height-xl');
    expect(readButtonSource()).not.toContain('.button-size-extra-large');
  });

  test('sizes read the shared 24/28/32/40px control height scale', () => {
    expect(readButtonHeightToken('xs')).toBe(1.5);
    expect(readButtonHeightToken('sm')).toBe(1.75);
    expect(readButtonHeightToken('md')).toBe(2);
    expect(readButtonHeightToken('lg')).toBe(2.5);
    for (const size of ['xs', 'sm', 'md', 'lg'] as const) {
      expect(readTokenSource()).toContain(
        `--cinder-button-height-${size}: var(--cinder-control-height-${size});`,
      );
    }
  });

  test('font-size ladder: lg=md-token, md stays sm', () => {
    const source = readTokenSource();
    expect(source).toContain('--cinder-button-font-size-md: var(--cinder-text-sm);');
    expect(source).toContain('--cinder-button-font-size-lg: var(--cinder-text-md);');
  });

  test('text scale defines the md step at 15px', () => {
    expect(readTokenSource()).toContain('--cinder-text-md: 0.9375rem;');
  });
});

// s2#11: a bare Lucide icon in a Button drew at its own 24px. The button sizes it at 1em, which
// follows the size step's font size; a sizing class on the icon (a utility) still wins.
describe('Button icon size', () => {
  test('an icon is 1em of the button text, so it follows the size step', () => {
    const block = readCssRuleBlock(readButtonSource(), '.cinder-button__icon > svg');
    expect(block).toMatch(/inline-size:\s*1em;/);
    expect(block).toMatch(/block-size:\s*1em;/);
  });

  test('a leading icon and a trailing icon are both drawn in the sized slot', () => {
    const icon = createRawSnippet(() => ({ render: () => '<svg width="24" height="24"></svg>' }));
    const { container } = render(Button, {
      props: { label: 'Send', leadingIcon: icon, trailingIcon: icon },
    });
    const slotted = [...container.querySelectorAll('svg')].map((svg) =>
      svg.parentElement?.classList.contains('cinder-button__icon'),
    );
    expect(slotted).toEqual([true, true]);
  });
});

describe('Button link variant', () => {
  test('renders the link variant as a button', () => {
    const { container } = render(Button, { props: { label: 'Add the key', variant: 'link' } });
    const button = container.querySelector('button');
    expect(button?.classList.contains('button-variant-link')).toBe(true);
    expect(button?.getAttribute('type')).toBe('button');
  });

  test('is an underlined accent word in the sentence’s type, with no fill, border or padding', () => {
    const source = readButtonSource();
    const block = readCssRuleBlock(source, '.cinder-button.button-variant-link');
    expectDeclaration(block, 'background', 'transparent');
    expectDeclaration(block, 'border-color', 'transparent');
    expectDeclaration(block, 'color', 'var(--cinder-accent-text)');
    expectDeclaration(block, 'text-decoration', 'underline');
    expectDeclaration(block, 'padding', '0');
    expectDeclaration(block, 'min-height', '0');
    expectDeclaration(block, 'font-size', 'inherit');
    expectDeclaration(block, 'line-height', 'inherit');
    // The underline stays on hover (every other button drops it), and a coarse pointer's raised
    // height never reaches the word: its 44px is the hit area's pseudo-element.
    expectDeclaration(
      readCssRuleBlock(source, '.cinder-button.button-variant-link:hover'),
      'text-decoration',
      'underline',
    );
    expectDeclaration(
      readCssRuleBlock(source, ".cinder-button[data-cinder-hit-target='44'].button-variant-link"),
      'min-height',
      '0',
    );
  });
});

describe('Button icon-only ghost CSS contract', () => {
  test('non-icon ghost variants remain transparent at rest', () => {
    const source = readButtonSource();

    const ghostBlock = readCssRuleBlock(source, '.cinder-button.button-variant-ghost');
    expectDeclaration(ghostBlock, 'background', 'transparent');
    expectDeclaration(ghostBlock, 'border-color', 'transparent');

    const ghostDangerBlock = readCssRuleBlock(source, '.cinder-button.button-variant-ghost-danger');
    expectDeclaration(ghostDangerBlock, 'background', 'transparent');
    expectDeclaration(ghostDangerBlock, 'border-color', 'transparent');

    const ghostAccentBlock = readCssRuleBlock(source, '.cinder-button.button-variant-ghost-accent');
    expectDeclaration(ghostAccentBlock, 'background', 'transparent');
    expectDeclaration(ghostAccentBlock, 'border-color', 'transparent');
    expectDeclaration(ghostAccentBlock, 'color', 'var(--cinder-accent-text)');
  });

  test('icon-only ghost variants declare resting chrome', () => {
    const source = readButtonSource();

    const ghostBlock = readCssRuleBlock(
      source,
      '.cinder-button[data-cinder-icon-only].button-variant-ghost',
    );
    expectDeclaration(ghostBlock, 'background', 'var(--cinder-surface)');
    expectDeclaration(ghostBlock, 'border-color', 'var(--cinder-border-muted)');
    expectColorMixBackgroundHasFallback(ghostBlock);

    const ghostDangerBlock = readCssRuleBlock(
      source,
      '.cinder-button[data-cinder-icon-only].button-variant-ghost-danger',
    );
    expectDeclaration(ghostDangerBlock, 'background', 'var(--cinder-status-danger-background)');
    expectDeclaration(ghostDangerBlock, 'border-color', 'var(--cinder-status-danger-border)');
    expectColorMixBackgroundHasFallback(ghostDangerBlock);
  });

  test('a quiet icon-only ghost rests as the bare glyph, after the resting chrome it replaces (row 02r)', () => {
    const source = readButtonSource();
    const quietSelector =
      '.cinder-button[data-cinder-icon-only].button-variant-ghost[data-cinder-quiet]';
    const block = readCssRuleBlock(source, quietSelector);
    expectDeclaration(block, 'background', 'transparent');
    expectDeclaration(block, 'border-color', 'transparent');
    expect(source.indexOf(quietSelector)).toBeGreaterThan(
      source.indexOf('.cinder-button[data-cinder-icon-only].button-variant-ghost {'),
    );
  });

  test('loading icon-only ghost-danger preserves resting chrome', () => {
    const source = readButtonSource();

    const transparentLoadingBlock = readCssRuleBlock(
      source,
      '.cinder-button.button-variant-ghost-danger[data-cinder-loading]',
    );
    expectDeclaration(transparentLoadingBlock, 'background', 'transparent');
    expectDeclaration(transparentLoadingBlock, 'border-color', 'transparent');

    const iconOnlyLoadingBlock = readCssRuleBlock(
      source,
      '.cinder-button[data-cinder-icon-only].button-variant-ghost-danger[data-cinder-loading]',
    );
    expectDeclaration(iconOnlyLoadingBlock, 'background', 'var(--cinder-status-danger-background)');
    expectDeclaration(iconOnlyLoadingBlock, 'border-color', 'var(--cinder-status-danger-border)');
    expectColorMixBackgroundHasFallback(iconOnlyLoadingBlock);

    expect(source.indexOf(iconOnlyLoadingBlock)).toBeGreaterThan(
      source.indexOf(transparentLoadingBlock),
    );
  });

  test('forced-colors icon-only ghost variants use system button colors', () => {
    const source = readButtonSource();

    const ghostBlock = readCssRuleBlocks(
      source,
      '.cinder-button[data-cinder-icon-only].button-variant-ghost',
    ).find((block) => block.includes('ButtonFace'));
    if (ghostBlock === undefined) throw new Error('Missing forced-colors icon-only ghost rule.');
    expectDeclaration(ghostBlock, 'background', 'ButtonFace');
    expectDeclaration(ghostBlock, 'border-color', 'ButtonBorder');
    expectDeclaration(ghostBlock, 'color', 'ButtonText');

    const ghostDangerBlock = readCssRuleBlocks(
      source,
      '.cinder-button[data-cinder-icon-only].button-variant-ghost-danger',
    ).find((block) => block.includes('ButtonFace'));
    if (ghostDangerBlock === undefined) {
      throw new Error('Missing forced-colors icon-only ghost-danger rule.');
    }
    expectDeclaration(ghostDangerBlock, 'background', 'ButtonFace');
    expectDeclaration(ghostDangerBlock, 'border-color', 'ButtonBorder');
    expectDeclaration(ghostDangerBlock, 'color', 'ButtonText');
  });
});

describe('Button is a filled pill by default (COR-2312)', () => {
  test('a Button with no variant draws the filled soft face', () => {
    const { getByRole } = render(Button, { props: { label: 'Save draft' } });
    expect(
      getByRole('button', { name: 'Save draft' }).classList.contains('button-variant-soft'),
    ).toBe(true);
  });

  test('the soft face is a tinted fill with no outline, and primary is unchanged', () => {
    const source = readButtonSource();
    const soft = readCssRuleBlock(source, '.cinder-button.button-variant-soft');
    expectDeclaration(soft, 'border-color', 'transparent');
    // The fill and label are the soft accent pair: 16% accent in light, one step above the 12% of
    // before (Loupe audit decisions, 2026-12-15: the soft fill read as empty space), and 24% in
    // dark with a label mixed 25% toward white, because the 16% fill was 1.3:1 from a dark page and
    // the label read weak (Loupe audit round two, 2026-12-16). The pair's values are pinned in
    // components/tokens/src/tokens/retuned-theme-values.test.ts.
    expectDeclaration(soft, 'background', 'var(--cinder-accent-soft-background)');
    expectDeclaration(soft, 'color', 'var(--cinder-accent-soft-text)');

    const primary = readCssRuleBlock(source, '.cinder-button.button-variant-primary');
    expectDeclaration(primary, 'background', 'var(--cinder-accent-solid)');
    expectDeclaration(primary, 'color', 'var(--cinder-accent-contrast)');
  });

  test('every size is a pill', () => {
    const tokens = readTokenSource();
    for (const name of ['', '-xs', '-sm', '-md', '-lg']) {
      expect(tokens).toContain(`--cinder-button-radius${name}: var(--cinder-radius-full);`);
    }
    for (const size of ['xs', 'sm', 'md', 'lg'] as const) {
      expect(
        readCssRuleBlock(
          readButtonSource(),
          `.cinder-button.button-size-${CONTROL_SIZE_NAMES[size]}`,
        ),
      ).toContain(`border-radius: var(--cinder-button-radius-${size});`);
    }
  });
});

describe('Button secondary surface states', () => {
  test('uses the public component variables for its resting surface', () => {
    const block = readCssRuleBlock(readButtonSource(), '.cinder-button.button-variant-secondary');
    expectDeclaration(block, 'background', 'var(--cinder-button-background)');
    expectDeclaration(block, 'color', 'var(--cinder-button-foreground)');
    expectDeclaration(block, 'border-color', 'var(--cinder-button-border)');
  });

  test('derives hover and pressed feedback from the raised resting fill', () => {
    const source = readButtonSource();
    expect(source).toMatch(
      /\.button-variant-secondary:hover[\s\S]*?background:\s*var\(--cinder-surface-raised-hover\)/,
    );
    expect(source).toMatch(
      /\.button-variant-secondary:active[\s\S]*?background:\s*var\(--cinder-surface-raised-pressed\)/,
    );
  });
});

describe('the pressed state of a toggle button', () => {
  test('a pressed button takes the filled accent face, with the filled focus gap and forced-colors fallback', () => {
    const source = readButtonSource();
    const [face] = readCssRuleBlocks(
      source,
      ".cinder-button[aria-pressed='true']:not(.button-variant-primary):not(.button-variant-danger):not(\n      :disabled\n    ):not([aria-disabled='true'], [data-cinder-loading])",
    );
    expect(face).toContain('background: var(--cinder-accent-solid);');
    expect(face).toContain('color: var(--cinder-accent-contrast);');
    expect(face).toContain('--_cinder-button-ring: var(--cinder-ring-color);');
    expect(source).toContain('background: Highlight;');
    expect(source).toContain('color: HighlightText;');
    expect(source).toMatch(
      /aria-pressed='true'\][^{]*:focus-visible[^{]*\{\s*box-shadow: var\(--_cinder-focus-ring-filled-shadow\)/s,
    );
  });

  test('the pressed attribute reaches the button and its name does not change', () => {
    const { getByRole, rerender } = render(Button, {
      props: { label: 'Capture', 'aria-pressed': 'true' },
    });
    expect(getByRole('button', { name: 'Capture' }).getAttribute('aria-pressed')).toBe('true');
    void rerender({ label: 'Capture', 'aria-pressed': 'false' });
    expect(getByRole('button', { name: 'Capture' }).getAttribute('aria-pressed')).toBe('false');
  });
});

describe('the current state of a button', () => {
  const faces = {
    primary: undefined,
    secondary: 'selected',
    soft: 'selected',
    danger: undefined,
    'soft-danger': 'danger',
    ghost: 'selected',
    'ghost-danger': 'danger',
    'ghost-accent': 'selected',
    link: undefined,
  } satisfies Record<ButtonVariant, 'selected' | 'danger' | undefined>;

  for (const [variant, face] of Object.entries(faces)) {
    test(`${variant} has the expected current face at rest and on hover`, () => {
      const source = readButtonSource().replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
      const selector =
        `.cinder-button[aria-current='true'].button-variant-${variant}` +
        ":not(:disabled):not([aria-disabled='true'], [data-cinder-loading]):not([aria-pressed='true'])";
      for (const state of ['', ':where(:hover)']) {
        const declarations = declarationsFor(source, selector + state);
        if (face === undefined) {
          expect(declarations.size).toBe(0);
          continue;
        }
        expect(declarations.get('background')).toBe(
          face === 'danger'
            ? 'var(--cinder-status-danger-background)'
            : 'var(--cinder-selected-background)',
        );
        expect(declarations.get('color')).toBe(
          face === 'danger' ? 'var(--cinder-status-danger-text)' : 'var(--cinder-text-default)',
        );
        expect(declarations.get('border-color')).toBe('transparent');
        expect(declarations.get('cursor')).toBe('default');
      }
    });
  }
});

// COR-2489: a quiet button that starts a line under text sat 13px inside the text edge (its 12px
// padding and its var(--cinder-border-width) transparent border).
describe('Button flush', () => {
  test('marks only a quiet button with a label', () => {
    const marked = (props: Record<string, unknown>) => {
      const view = render(Button, { props: { label: 'Show raw payloads', flush: true, ...props } });
      const result = view.getByRole('button').hasAttribute('data-cinder-flush');
      view.unmount();
      return result;
    };
    expect(marked({ variant: 'ghost-accent' })).toBe(true);
    expect(marked({ variant: 'ghost' })).toBe(true);
    expect(marked({ variant: 'ghost-danger' })).toBe(true);
    expect(marked({ variant: 'secondary' })).toBe(false);
    expect(marked({ variant: 'primary' })).toBe(false);
    expect(marked({ variant: 'ghost-accent', flush: false })).toBe(false);
  });

  test('pulls the button back by its own inline padding and border at each size', () => {
    const css = readButtonSource().replace(/\s+/g, ' ');
    expect(css).toContain(
      '.cinder-button[data-cinder-flush] { --_cinder-button-flush-offset: calc(var(--cinder-button-padding-x-sm) + 1px); margin-inline-start: calc(-1 * var(--_cinder-button-flush-offset)); max-inline-size: calc(100% + var(--_cinder-button-flush-offset)); }',
    );
    for (const size of ['xs', 'md', 'lg'] as const) {
      expect(css).toContain(
        `.cinder-button[data-cinder-flush].button-size-${CONTROL_SIZE_NAMES[size]} { --_cinder-button-flush-offset: calc(var(--cinder-button-padding-x-${size}) + 1px); }`,
      );
    }
    expect(css).toContain('border: var(--cinder-border-width) solid var(--cinder-button-border);');
  });
});

describe('Button loading spinner', () => {
  test('the spinner is a faint full ring with a bright arc, so a frozen frame is not a letter C', () => {
    const spinner = declarationsFor(
      readButtonSource(),
      '.cinder-button[data-cinder-loading]::after',
    );
    expect(spinner.get('border')).toContain('color-mix(in srgb, currentColor 25%, transparent)');
    expect(spinner.get('border-inline-end-color')).toBe('currentColor');
  });
});

describe('disabled destructive icon button', () => {
  test('keeps a danger edge and a softened danger glyph so it differs from a disabled Edit', () => {
    const source = readButtonSource();
    expect(source).toMatch(
      /\.cinder-button\[data-cinder-icon-only\]\.button-variant-ghost-danger\[aria-disabled='true'\]:not\(\s*\[data-cinder-loading\]\s*\) \{\s*color: color-mix\(in oklab, var\(--cinder-status-danger-text\), var\(--cinder-surface\) 45%\);\s*border-color: var\(--cinder-status-danger-border\);/,
    );
  });
});
