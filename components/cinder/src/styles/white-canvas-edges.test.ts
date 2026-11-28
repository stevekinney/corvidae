/**
 * COR-2697: on the white light page a panel can no longer part from the page by fill, so each
 * surface that relied on the grey canvas draws the page hairline, `--_cinder-page-edge`: the quiet
 * structural `--cinder-border` in light (owner, 2026-11-25: "Quiet hairline, ~1.4:1") and transparent
 * in dark, where the canvas still sits a fill step below the surface. These pin the declarations.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'bun:test';
import { parse, type Rule } from 'postcss';

function css(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
}

/** Every declaration of `property` in rules whose selector, without whitespace, equals `selector`. */
function declarations(source: string, selector: string, property: string): string[] {
  const wanted = selector.replaceAll(/\s+/g, '');
  const values: string[] = [];
  parse(source).walkRules((rule: Rule) => {
    if (rule.selectors.some((candidate) => candidate.replaceAll(/\s+/g, '') === wanted)) {
      rule.walkDecls(property, (decl) => {
        values.push(decl.value.replaceAll(/\s+/g, ' '));
      });
    }
  });
  return values;
}

const HAIRLINE = 'var(--cinder-border-width) solid var(--_cinder-page-edge)';

describe('surfaces that met the page by fill draw the hairline on a white page', () => {
  test('the page edge is the structural border in light and transparent in dark', () => {
    expect(css('./foundation.css')).toContain(
      '--_cinder-page-edge: light-dark(var(--cinder-border), transparent);',
    );
  });

  test('a card with the default edge draws the page hairline, in light only', () => {
    expect(
      declarations(
        css('../components/card/card.css'),
        ".cinder-card[data-cinder-edge='none']",
        'border-color',
      ),
    ).toContain('var(--_cinder-page-edge)');
  });

  test('the sidebar draws a hairline at its inline end', () => {
    expect(
      declarations(
        css('../components/sidebar/sidebar.css'),
        '.cinder-sidebar',
        'border-inline-end',
      ),
    ).toContain(HAIRLINE);
  });

  test('a GroupedList group draws the page hairline unless a surface it sits on hides it', () => {
    // A modal drawer is the surface there, not the page, so it can turn the group's edge off
    // (`--_cinder-grouped-list-group-edge`); everywhere else the group draws the page hairline.
    expect(
      declarations(
        css('../components/grouped-list/grouped-list.css'),
        '.cinder-grouped-list__group',
        'border',
      ),
    ).toContain(
      'var(--cinder-border-width) solid var(--_cinder-grouped-list-group-edge, var(--_cinder-page-edge))',
    );
  });

  for (const [file, selector] of [
    ['../components/list-detail/list-detail.css', '.cinder-list-detail__panels'],
    [
      '../components/steps/steps.css',
      ".cinder-steps[data-cinder-variant='checklist'] .cinder-steps__list",
    ],
    ['../components/inspector/inspector.css', '.cinder-inspector__group'],
    [
      '../components/description-list/description-list.css',
      ".cinder-description-list[data-cinder-variant='fields'][data-cinder-framed]::before",
    ],
  ] as const) {
    test(`${selector} draws the hairline`, () => {
      expect(declarations(css(file), selector, 'border')).toContain(HAIRLINE);
    });
  }
});
