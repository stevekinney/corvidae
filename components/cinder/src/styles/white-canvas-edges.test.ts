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

  // The edge must take no layout, in light or dark (design review round 1): a real border is 1px wide
  // even when it is transparent, so it shifted a modal drawer's rows off their label and moved dark
  // layout. Each surface draws the edge on a `::after` overlay over its own box instead.
  const OVERLAY_SURFACES = [
    [
      '../components/sidebar/sidebar.css',
      '.cinder-sidebar',
      'border-inline-end',
      'var(--_cinder-page-edge)',
    ],
    [
      '../components/grouped-list/grouped-list.css',
      '.cinder-grouped-list__group',
      'border',
      'var(--_cinder-grouped-list-group-edge, var(--_cinder-page-edge))',
    ],
    [
      '../components/list-detail/list-detail.css',
      '.cinder-list-detail__panels',
      'border',
      'var(--_cinder-page-edge)',
    ],
    [
      '../components/steps/steps.css',
      ".cinder-steps[data-cinder-variant='checklist'] .cinder-steps__list",
      'border',
      'var(--_cinder-page-edge)',
    ],
    [
      '../components/inspector/inspector.css',
      '.cinder-inspector__group',
      'border',
      'var(--_cinder-page-edge)',
    ],
    // Design review round 2: these share GroupedList's surface (the raised fill, no border, the
    // surface radius), so on the white page they need its edge too. The loading placeholder stands
    // in for a GroupedList, so it draws the same edge and nothing moves when the list arrives.
    [
      '../components/form-section/form-section.css',
      ".cinder-form-section[data-grouped='true'] .cinder-form-section__grid",
      'border',
      'var(--_cinder-page-edge)',
    ],
    [
      '../components/statistic-group/statistic-group.css',
      ".cinder-statistic-group[data-cinder-variant='default']",
      'border',
      'var(--_cinder-page-edge)',
    ],
    [
      '../components/skeleton/skeleton.css',
      '.cinder-skeleton-grouped',
      'border',
      'var(--_cinder-page-edge)',
    ],
  ] as const;

  for (const [file, selector, property, edge] of OVERLAY_SURFACES) {
    test(`${selector} draws the page edge on a layout-free overlay`, () => {
      const source = css(file);
      // The surface itself draws no page-edge border, so it takes no layout.
      const own = [
        ...declarations(source, selector, 'border'),
        ...declarations(source, selector, property),
      ];
      expect(own.some((value) => value.includes('_cinder-page-edge'))).toBe(false);
      expect(declarations(source, selector, 'position')).toContain('relative');
      const overlay = `${selector}::after`;
      expect(declarations(source, overlay, 'content')).toContain("''");
      expect(declarations(source, overlay, 'position')).toContain('absolute');
      expect(declarations(source, overlay, 'inset')).toContain('0');
      expect(declarations(source, overlay, 'pointer-events')).toContain('none');
      expect(declarations(source, overlay, 'border-radius')).toContain('inherit');
      expect(declarations(source, overlay, property)).toContain(
        `var(--cinder-border-width) solid ${edge}`,
      );
    });
  }

  // A framed Table's frame is a scroll box, and an overlay inside a scroll box scrolls away with the
  // columns; its `::after` is already the scroll fade. So the frame draws the page edge as an outline
  // inset by its own width: it takes no layout, follows the radius and stays put while the columns
  // scroll. The focus ring is a box-shadow, so the outline is free at rest.
  const TABLE_FRAMES = [
    '.cinder-table-scroll:not([data-cinder-frameless])',
    '.cinder-table:not(.cinder-table-scroll > .cinder-table, [data-cinder-frameless])',
  ];

  for (const selector of TABLE_FRAMES) {
    test(`a framed Table (${selector}) draws the page edge as an inset outline`, () => {
      const source = css('../components/table/table.css');
      expect(declarations(source, selector, 'outline')).toContain(HAIRLINE);
      expect(declarations(source, selector, 'outline-offset')).toContain(
        'calc(var(--cinder-border-width) * -1)',
      );
    });
  }

  test('a framed Table inside a Card keeps its muted border and draws no page outline', () => {
    const source = css('../components/table/table.css');
    expect(
      declarations(
        source,
        ".cinder-card[data-cinder-variant='card'] .cinder-table-scroll:not([data-cinder-frameless])",
        'outline',
      ),
    ).toContain('0');
  });

  // A GroupedList inside a grouped FormSection sits on the section's surface, so it draws no edge of
  // its own: the section is the surface, as in a modal drawer (no box in a box, one shared edge).
  test('a GroupedList inside a grouped FormSection draws no edge of its own', () => {
    expect(
      declarations(
        css('../components/form-section/form-section.css'),
        ".cinder-form-section[data-grouped='true'] .cinder-form-section__grid",
        '--_cinder-grouped-list-group-edge',
      ),
    ).toContain('transparent');
  });

  test('a framed DescriptionList already draws its edge on an overlay', () => {
    expect(
      declarations(
        css('../components/description-list/description-list.css'),
        ".cinder-description-list[data-cinder-variant='fields'][data-cinder-framed]::before",
        'border',
      ),
    ).toContain(HAIRLINE);
  });
});
