/// <reference lib="dom" />
/**
 * COR-1821: a primary Button never takes a status tone from its container, and a disabled Button
 * looks disabled the same way in every variant. No stylesheet re-faces a Button beneath a tone,
 * variant, severity, status or state ancestor, with one named exception: PageHeader's hero band on
 * its `accent` and `night` tones (COR-2320 AC10), a dark surface band the header owns rather than
 * a status tone, which provides a white primary and a translucent secondary
 * (`HERO_BAND_EXCEPTION` in `button-retoning-support.ts`).
 *
 * happy-dom does not compute styles from stylesheets, so the visual halves are pinned against the
 * CSS source with `postcss`, as `callout.css.test.ts` does. The render half proves the structure:
 * the Button inside a danger Card is still a primary Button.
 */

import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'bun:test';
import { parse, type AtRule, type Container, type Document, type Rule } from 'postcss';

import { cinderSource } from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';
import { collapseSelector } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

import { retoningSelectors } from '@lostgradient/button/components/button/button-retoning.test-support.ts';
import type { ButtonVariant } from '@lostgradient/button/components/button/button.types.ts';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: InDangerCard } =
  await import('@lostgradient/button/components/button/button-in-danger-card.fixture.svelte');

function loadCss(path: string): string {
  return readFileSync(cinderSource(path), 'utf8');
}

const buttonCss = loadCss('components/button/button.css');

const VARIANTS: ButtonVariant[] = [
  'primary',
  'secondary',
  'soft',
  'danger',
  'soft-danger',
  'ghost',
  'ghost-danger',
  'ghost-accent',
  'link',
];

function isInsideMedia(rule: Rule): boolean {
  let ancestor: Container | Document | undefined = rule.parent;
  while (ancestor !== undefined) {
    if (ancestor.type === 'atrule' && (ancestor as AtRule).name !== 'layer') return true;
    ancestor = ancestor.parent;
  }
  return false;
}

/**
 * The declarations a disabled (not loading) button of `variant` ends up with: every unconditional
 * rule that matches it, last rule wins, with the button's private properties resolved. A rule for
 * the icon-only face or the disabled state outweighs the shared ones, as its selector does.
 */
function disabledDeclarations(variant: ButtonVariant, iconOnly = false): Map<string, string> {
  const button = document.createElement('button');
  button.className = `cinder-button button-variant-${variant}`;
  button.disabled = true;
  if (iconOnly) button.dataset['cinderIconOnly'] = '';
  const matching: Rule[] = [];
  parse(buttonCss).walkRules((rule) => {
    if (isInsideMedia(rule) || /:hover|:active|:focus|::/.test(rule.selector)) return;
    if (button.matches(collapseSelector(rule.selector))) matching.push(rule);
  });
  const disabledStates = matching.filter((rule) => rule.selector.includes(':disabled'));
  const merged = new Map<string, string>();
  for (const rule of [
    ...matching.filter((candidate) => !disabledStates.includes(candidate)),
    ...disabledStates,
  ]) {
    rule.walkDecls((declaration) => {
      merged.set(declaration.prop, declaration.value);
    });
  }
  for (const [property, value] of merged) {
    const reference = /^var\((--_cinder-button-[\w-]+)\)$/.exec(value)?.[1];
    if (reference) merged.set(property, merged.get(reference) ?? value);
  }
  return merged;
}

describe('Button disabled looks disabled in every variant', () => {
  test('the variant list covers every variant the stylesheet knows', () => {
    const named = new Set(
      [...buttonCss.matchAll(/\.button-variant-([a-z-]+)/g)].map((match) => match[1]),
    );
    expect([...named].sort((a, b) => String(a).localeCompare(String(b)))).toEqual(
      [...VARIANTS].sort((a, b) => a.localeCompare(b)),
    );
  });

  test.each(VARIANTS)('a disabled %s button reads as disabled, not as its tone', (variant) => {
    const declarations = disabledDeclarations(variant);
    expect(declarations.get('color')).toBe('var(--cinder-text-disabled)');
    expect(['var(--cinder-surface-inset)', 'transparent']).toContain(
      declarations.get('background') ?? '',
    );
    expect(['var(--cinder-border-muted)', 'transparent']).toContain(
      declarations.get('border-color') ?? '',
    );
  });

  test('a disabled icon-only ghost button reads as disabled, not as its tone', () => {
    const declarations = disabledDeclarations('ghost', true);
    expect(declarations.get('color')).toBe('var(--cinder-text-disabled)');
    // Round two of the Loupe audit (2026-12-16): the disabled box keeps its edge and loses its
    // fill, so it never reads as louder than the enabled wash beside it.
    expect(declarations.get('background')).toBe('transparent');
    expect(declarations.get('border-color')).toBe('var(--cinder-border-muted)');
  });

  test('a disabled icon-only ghost-danger button recedes but keeps a danger hint', () => {
    // Round four of the Loupe audit (2026-12-17): the fully grey disabled trash was identical to
    // the disabled pencil beside it, so a destructive control read as an edit control. It still
    // loses its fill, and its glyph is softened toward the surface.
    const declarations = disabledDeclarations('ghost-danger', true);
    expect(declarations.get('background')).toBe('transparent');
    expect(declarations.get('border-color')).toBe('var(--cinder-status-danger-border)');
    expect(declarations.get('color')).toContain('var(--cinder-status-danger-text)');
    expect(declarations.get('color')).toContain('var(--cinder-surface) 45%');
  });

  test('no disabled rule paints a status or accent tone', () => {
    const rules: string[] = [];
    parse(buttonCss).walkRules((rule) => {
      // What the selector asks for, without what it excludes: `:not(:disabled)` paints a live button.
      const asksFor = collapseSelector(rule.selector).replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '');
      if (!asksFor.includes(':disabled') && !asksFor.includes("[aria-disabled='true']")) return;
      // The one exception: the disabled icon-only ghost-danger hint tested above.
      if (rule.selector.includes('icon-only].button-variant-ghost-danger')) return;
      rule.walkDecls((declaration) => {
        if (/--cinder-(?:status|accent)-/.test(declaration.value)) {
          rules.push(`${rule.selector} { ${declaration.prop}: ${declaration.value} }`);
        }
      });
    });
    expect(rules).toEqual([]);
  });

  test('no disabled rule fades the button with opacity (COR-2303)', () => {
    const rules: string[] = [];
    parse(buttonCss).walkRules((rule) => {
      if (!rule.selector.includes(':disabled') && !rule.selector.includes("[aria-disabled='true']"))
        return;
      rule.walkDecls('opacity', () => {
        rules.push(rule.selector);
      });
    });
    expect(rules).toEqual([]);
  });
});

describe('a primary Button never takes a container tone', () => {
  test('a primary Button inside a danger Card renders the primary tone', () => {
    const { container } = render(InDangerCard);
    const card = container.querySelector('.cinder-card');
    const primary = container.querySelector('button.button-variant-primary');
    expect(card?.getAttribute('data-cinder-tone')).toBe('danger');
    expect(primary).not.toBeNull();
    expect(primary?.closest('.cinder-card')).toBe(card);
    expect(primary?.classList.contains('button-variant-primary')).toBe(true);
  });

  test('the primary face reads the accent tokens, which no container rebinds', () => {
    const primary = parse(buttonCss);
    let background: string | undefined;
    let color: string | undefined;
    primary.walkRules((rule) => {
      if (rule.selector !== '.cinder-button.button-variant-primary') return;
      rule.walkDecls('--_cinder-button-face', (declaration) => {
        background = declaration.value;
      });
      rule.walkDecls('--_cinder-button-text', (declaration) => {
        color = declaration.value;
      });
    });
    expect(background).toBe('var(--cinder-accent-solid)');
    expect(color).toBe('var(--cinder-accent-contrast)');
  });

  test('the hero band exception covers only the PageHeader accent and night bands', () => {
    const planted = [
      ".cinder-card[data-cinder-tone='danger'] .cinder-button.button-variant-primary { background: red; }",
      ".cinder-page-header[data-cinder-tone='tint'] .cinder-button.button-variant-primary { background: red; }",
      ":is(.cinder-page-header[data-cinder-tone='accent'], .cinder-card[data-cinder-tone='danger']) .cinder-button { color: red; }",
    ].join('\n');
    // A status or tone ancestor still fails, in PageHeader's own file and in any other.
    expect(retoningSelectors('components/page-header/page-header.css', planted)).toHaveLength(3);
    expect(retoningSelectors('components/card/card.css', planted)).toHaveLength(3);

    const heroBand =
      ":is(.cinder-page-header[data-cinder-tone='accent'], .cinder-page-header[data-cinder-tone='night']) .cinder-button.button-variant-primary { background: white; }";
    expect(retoningSelectors('components/page-header/page-header.css', heroBand)).toEqual([]);
    // The same selector in another component's stylesheet is not excepted.
    expect(retoningSelectors('components/card/card.css', heroBand)).toHaveLength(1);
  });
});
