import { readFile } from 'node:fs/promises';

import { describe, expect, test } from 'bun:test';

const TOKENS_BASE_PATH = new URL(import.meta.resolve('@lostgradient/tokens/tokens-base.css'));
const FOUNDATION_CSS_PATH = new URL(import.meta.resolve('@lostgradient/foundation/foundation.css'));
const CODE_BLOCK_CSS_PATH = new URL(
  '../../../code-block/src/components/code-block/code-block.css',
  import.meta.url,
);
const SIDEBAR_CSS_PATH = new URL(
  '../../../side-navigation/src/components/sidebar/sidebar.css',
  import.meta.url,
);
const DRAWER_CSS_PATH = new URL(
  '../../../drawer/src/components/drawer/drawer.css',
  import.meta.url,
);
const BUTTON_CSS_PATH = new URL(
  '../../../button/src/components/button/button.css',
  import.meta.url,
);
const NAVIGATION_ITEM_CSS_PATH = new URL(
  '../../../navigation-item/src/components/navigation-item/navigation-item.css',
  import.meta.url,
);
const SIDE_NAVIGATION_GROUP_CSS_PATH = new URL(
  '../../../side-navigation/src/components/side-navigation-group/side-navigation-group.css',
  import.meta.url,
);

function extractRuleBlock(css: string, selector: string): string {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The selector has to start its rule, not end the selector list of a rule that names others.
  const selectorPattern = new RegExp(`(?<!,\\n)^${escapedSelector}\\s*\\{`, 'm');
  const selectorMatch = selectorPattern.exec(css);
  if (!selectorMatch) throw new Error(`Missing ${selector} rule`);

  const openBrace = css.indexOf('{', selectorMatch.index);
  let depth = 0;

  for (let index = openBrace; index < css.length; index += 1) {
    const character = css[index];
    if (character === '{') depth += 1;
    if (character === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, index);
    }
  }

  throw new Error(`Unclosed ${selector} rule`);
}

function expectDeclarations(block: string, declarations: Record<string, string>): void {
  for (const [property, value] of Object.entries(declarations)) {
    expect(block).toContain(`${property}: ${value};`);
  }
}

describe('scoped theme tokens', () => {
  test('every themed token is declared once, for :root and both data-theme scopes together', async () => {
    const css = await readFile(TOKENS_BASE_PATH, 'utf8');
    const root = extractRuleBlock(css, ':root');
    const themed = extractRuleBlock(css, ":root,\n[data-theme='dark'],\n[data-theme='light']");

    // `light-dark()` in a custom property travels as text and reads the `color-scheme` where it is
    // used, so a scope needs only its own `color-scheme` to pick the arm. Each scope still
    // redeclares the tokens, so a value an ancestor replaced never reaches it.
    expectDeclarations(themed, {
      '--cinder-surface-canvas': 'light-dark(oklch(100% 0 255), oklch(14.5% 0.022 265))',
      '--cinder-accent-solid-hover': 'oklch(from var(--cinder-accent-solid) calc(l - 0.08) c h)',
      '--cinder-accent-text-hover': 'oklch(from var(--cinder-accent-text) calc(l - 0.08) c h)',
      '--cinder-ring-offset-color': 'var(--cinder-surface-raised)',
    });
    expect(themed).toContain('0 1px 2px light-dark(oklch(0% 0 0 / 0.1), oklch(0% 0 0 / 0.35)),');
    // A copy per theme shipped 20 KB of repeats and let the copies drift from `:root`.
    for (const theme of ['dark', 'light']) {
      const scope = extractRuleBlock(css, `[data-theme='${theme}']`);
      expectDeclarations(scope, { 'color-scheme': theme });
      expect(scope).not.toContain('--cinder-');
    }
    const names = (block: string) =>
      [...block.matchAll(/^\s*(--cinder-[\w-]+):/gm)].map((match) => match[1]!);
    expect(names(themed).length).toBeGreaterThan(100);
    expect(names(root).filter((name) => names(themed).includes(name))).toEqual([]);
    // A color that names a theme's arm belongs to the shared block, or no scope would reset it.
    expect(root).not.toContain('light-dark(');
  });

  test('Sidebar and Drawer surfaces use scoped semantic tokens', async () => {
    const [sidebarCss, drawerCss, buttonCss, navigationItemCss, sideNavigationGroupCss] =
      await Promise.all([
        readFile(SIDEBAR_CSS_PATH, 'utf8'),
        readFile(DRAWER_CSS_PATH, 'utf8'),
        readFile(BUTTON_CSS_PATH, 'utf8'),
        readFile(NAVIGATION_ITEM_CSS_PATH, 'utf8'),
        readFile(SIDE_NAVIGATION_GROUP_CSS_PATH, 'utf8'),
      ]);

    expect(sidebarCss).toContain('background: var(--cinder-surface);');
    // The root rule draws no edge of its own: the popover's border is undone there. Other rules in
    // the file say `border: 0` too, so only this rule's block is read.
    expectDeclarations(extractRuleBlock(sidebarCss, '  .cinder-sidebar'), { border: '0' });
    expect(sidebarCss).toContain(
      'border-block-start: var(--cinder-border-width) solid var(--cinder-border-muted);',
    );
    expect(navigationItemCss).toContain('color: var(--cinder-text-muted);');
    expect(navigationItemCss).toContain('color: var(--cinder-text-default);');
    expect(navigationItemCss).toContain('background-color: var(--cinder-surface-hover);');
    expect(navigationItemCss).toContain('background-color: var(--cinder-selected-background);');
    expect(navigationItemCss).not.toContain('--_cinder-navigation-item-pill-shadow');
    expect(navigationItemCss).toContain(
      'var(--_cinder-navigation-item-ring, var(--cinder-ring-color))',
    );
    expect(navigationItemCss).toContain('border-bottom-color: var(--cinder-accent-solid);');
    expect(navigationItemCss).not.toContain('border-inline-start');
    expect(sideNavigationGroupCss).toContain(
      'var(--_cinder-side-navigation-group-trigger-ring, var(--cinder-ring-color))',
    );

    expect(drawerCss).toContain('background-color: var(--cinder-overlay-backdrop);');
    expect(drawerCss).toContain('background: var(--cinder-surface-raised);');
    expect(drawerCss).toContain(
      'border-inline-start: var(--cinder-border-width) solid var(--cinder-border);',
    );
    expect(drawerCss).toContain(
      'border-inline-end: var(--cinder-border-width) solid var(--cinder-border);',
    );
    // The header and footer rules take the muted border only while the body scrolls (COR-2448 AC4).
    expect(drawerCss).toContain('border-block-end-color: var(--cinder-border-muted);');
    expect(drawerCss).toContain('border-block-start-color: var(--cinder-border-muted);');
    expect(drawerCss).toContain('color: var(--cinder-text-default);');
    expect(drawerCss).toContain('color: var(--cinder-text-muted);');
    expect(buttonCss).toContain('--_cinder-button-face: var(--cinder-accent-solid);');
    expect(buttonCss).toContain('--_cinder-button-text: var(--cinder-accent-contrast);');
    expect(buttonCss).toContain('--_cinder-button-face: var(--cinder-status-danger-solid);');
    expect(buttonCss).toContain('--_cinder-button-text: var(--cinder-status-danger-contrast);');
    expect(buttonCss).toContain('background: var(--cinder-status-danger-background);');
    expect(buttonCss).toContain('color: var(--cinder-status-danger-text);');
    expect(buttonCss).toContain('border-color: var(--cinder-status-danger-border);');
  });

  test('foundation recomputes scoped focus and scoped Shiki dark overrides', async () => {
    const [foundationCss, codeBlockCss] = await Promise.all([
      readFile(FOUNDATION_CSS_PATH, 'utf8'),
      readFile(CODE_BLOCK_CSS_PATH, 'utf8'),
    ]);

    expect(foundationCss).toContain("[data-theme='dark'],\n[data-theme='light']");
    expect(foundationCss).not.toContain('@scope');
    expect(foundationCss).toContain("[data-theme='dark']");
    // Token colors follow the `color-scheme` in effect through `light-dark()`, so a nested
    // `[data-theme]` island, the root attribute and the OS preference all resolve the same way and
    // no theme-attribute selector chain is needed.
    expect(codeBlockCss).toContain('color: light-dark(var(--shiki-light), var(--shiki-dark));');
    expect(codeBlockCss).not.toContain("[data-cinder-theme='dark']\n    .cinder-code-block");
    expect(foundationCss).not.toContain('--shiki');
    expect(foundationCss).not.toContain('revert-layer');
  });

  test('an explicit reduced-motion preference disables component animation and transitions', async () => {
    const foundationCss = await readFile(FOUNDATION_CSS_PATH, 'utf8');
    const explicitPreferenceBlock = extractRuleBlock(
      foundationCss,
      ":root[data-reduced-motion='on'] *,\n:root[data-reduced-motion='on'],\n:root[data-reduced-motion='on'] *::before,\n:root[data-reduced-motion='on'] *::after",
    );

    expectDeclarations(explicitPreferenceBlock, {
      animation: 'none !important',
      transition: 'none !important',
      'scroll-behavior': 'auto !important',
    });
  });
});
