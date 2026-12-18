/**
 * COR-2697: on the white light page a panel can no longer part from the page by fill, so each
 * surface that relied on the grey canvas draws the page hairline, `--_cinder-page-edge`: the quiet
 * structural `--cinder-border` in light (owner, 2026-11-25: "Quiet hairline, ~1.4:1") and transparent
 * in dark, where the canvas still sits a fill step below the surface. These pin the declarations.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'bun:test';
import { parse, type Rule } from 'postcss';

import { cinderPath } from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

function css(path: string): string {
  return readFileSync(cinderPath(path, import.meta.url), 'utf8');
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
    expect(css(import.meta.resolve('@lostgradient/foundation/foundation.css'))).toContain(
      '--_cinder-page-edge: light-dark(var(--cinder-border), transparent);',
    );
  });

  // The default card draws the page edge: a hairline in light and none in dark, where it parts
  // from the page by fill (owner decision COR-2697; COR-2311 holds a card borderless by default).
  test('a card with the default edge draws the page edge', () => {
    expect(
      declarations(
        css('../../../card/src/components/card/card.css'),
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
      '../../../side-navigation/src/components/sidebar/sidebar.css',
      '.cinder-sidebar',
      'border-inline-end',
      'var(--_cinder-page-edge)',
    ],
    [
      '../../../grouped-list/src/components/grouped-list/grouped-list.css',
      '.cinder-grouped-list__group',
      'border',
      'var(--_cinder-grouped-list-group-edge, var(--_cinder-page-edge))',
    ],
    [
      '../../../list-detail/src/components/list-detail/list-detail.css',
      '.cinder-list-detail__panels',
      'border',
      'var(--_cinder-page-edge)',
    ],
    [
      '../../../steps/src/components/steps/steps.css',
      ".cinder-steps[data-cinder-variant='checklist'] .cinder-steps__list",
      'border',
      'var(--_cinder-page-edge)',
    ],
    [
      '../../../inspector/src/components/inspector/inspector.css',
      '.cinder-inspector__group',
      'border',
      'var(--_cinder-page-edge)',
    ],
    // Design review round 2: these share GroupedList's surface (the raised fill, no border, the
    // surface radius), so on the white page they need its edge too. The loading placeholder stands
    // in for a GroupedList, so it draws the same edge and nothing moves when the list arrives.
    [
      '../../../form-section/src/components/form-section/form-section.css',
      ".cinder-form-section[data-grouped='true'] .cinder-form-section__grid",
      'border',
      'var(--_cinder-page-edge)',
    ],
    [
      '../../../statistic/src/components/statistic-group/statistic-group.css',
      ".cinder-statistic-group[data-cinder-variant='default']",
      'border',
      'var(--_cinder-page-edge)',
    ],
    [
      '../../../skeleton/src/components/skeleton/skeleton.css',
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

  // A framed Table's frame is a scroll box. An overlay inside it would scroll with the columns, an
  // outline is painted under the rows and the opaque scroll fade (design review round 3), and its
  // `::after` is the fade. So the frame's edge is a sticky `::before` the full width of the box, with
  // a negative end margin so it takes no room, pinned to both inline ends so it never scrolls, and
  // stacked above the rows and the fade. A table with no scroll box draws it on its own `::after`.
  test('a framed Table scroll box draws the page edge on a sticky overlay that never scrolls', () => {
    const source = css('../../../table/src/components/table/table.css');
    const edge = '.cinder-table-scroll:not([data-cinder-frameless])::before';
    expect(declarations(source, edge, 'content')).toContain("''");
    expect(declarations(source, edge, 'position')).toContain('sticky');
    expect(declarations(source, edge, 'inset-inline')).toContain('0');
    expect(declarations(source, edge, 'inline-size')).toContain('100%');
    expect(declarations(source, edge, 'margin-inline-end')).toContain('-100%');
    expect(declarations(source, edge, 'z-index')).toContain('2');
    expect(declarations(source, edge, 'pointer-events')).toContain('none');
    expect(declarations(source, edge, 'border')).toContain(HAIRLINE);
    // No outline is left on the frame: it was painted under the rows and the fade.
    expect(
      declarations(source, '.cinder-table-scroll:not([data-cinder-frameless])', 'outline'),
    ).toEqual([]);
  });

  test('a framed Table with no scroll box draws the page edge on its own overlay', () => {
    const source = css('../../../table/src/components/table/table.css');
    const table =
      '.cinder-table:not(.cinder-table-scroll > .cinder-table, [data-cinder-frameless])';
    expect(declarations(source, table, 'position')).toContain('relative');
    expect(declarations(source, `${table}::after`, 'border')).toContain(HAIRLINE);
    expect(declarations(source, `${table}::after`, 'inset')).toContain('0');
  });

  test('a framed Table inside a Card keeps its muted border and draws no page edge', () => {
    const source = css('../../../table/src/components/table/table.css');
    expect(
      declarations(
        source,
        ".cinder-card[data-cinder-variant='card'] .cinder-table-scroll:not([data-cinder-frameless])::before",
        'content',
      ),
    ).toContain('none');
  });

  // A grouped FormSection with the muted tone already draws its own quiet border, in both themes, so
  // the page-edge overlay stands down there: one edge, never two stacked lines (design review round 3).
  test('a muted grouped FormSection draws one edge, its own border, and no page-edge overlay', () => {
    const source = css('../../../form-section/src/components/form-section/form-section.css');
    const muted =
      ".cinder-form-section[data-grouped='true'][data-cinder-border-tone='muted'] .cinder-form-section__grid";
    expect(declarations(source, muted, 'border')).toContain(
      'var(--cinder-border-width) solid var(--cinder-border-muted)',
    );
    expect(declarations(source, `${muted}::after`, 'content')).toContain('none');
  });

  // A GroupedList inside a grouped FormSection sits on the section's surface, so it draws no edge of
  // its own: the section is the surface, as in a modal drawer (no box in a box, one shared edge).
  test('a GroupedList inside a grouped FormSection draws no edge of its own', () => {
    expect(
      declarations(
        css('../../../form-section/src/components/form-section/form-section.css'),
        ".cinder-form-section[data-grouped='true'] .cinder-form-section__grid",
        '--_cinder-grouped-list-group-edge',
      ),
    ).toContain('transparent');
  });

  test('a framed DescriptionList already draws its edge on an overlay', () => {
    expect(
      declarations(
        css('../../../description-list/src/components/description-list/description-list.css'),
        ".cinder-description-list[data-cinder-variant='fields'][data-cinder-framed]::before",
        'border',
      ),
    ).toContain(HAIRLINE);
  });
});
