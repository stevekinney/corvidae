/**
 * A rail row bleeds back over the marker column so a selected row's tint wraps the marker, but it
 * must not bleed past the rail's end edge: that scrolled a 320px page sideways by the bleed.
 * Layout cannot run here, so this pins the CSS shape.
 */
import { describe, expect, test } from 'bun:test';
import { parse, type Rule } from 'postcss';

const css = await Bun.file(new URL('./tool-call-rail.css', import.meta.url)).text();

function declarationOf(selector: string, property: string): string | undefined {
  let value: string | undefined;
  parse(css).walkRules((rule: Rule) => {
    if (rule.selectors.includes(selector) && rule.parent?.type === 'atrule') {
      rule.walkDecls(property, (declaration) => {
        value = declaration.value;
      });
    }
  });
  return value;
}

describe('tool call rail row width', () => {
  test('a row ends at the rail end edge instead of bleeding past it', () => {
    const size = declarationOf('.cinder-tool-call-rail__row', 'inline-size')?.replaceAll(
      /\s+/g,
      ' ',
    );
    expect(size).toContain('var(--_cinder-tool-call-rail-bleed)');
    expect(size).not.toContain('2 *');
    const margin = declarationOf('.cinder-tool-call-rail__row', 'margin')?.replaceAll(/\s+/g, ' ');
    expect(margin?.startsWith('0 0 0 ')).toBe(true);
  });
});

describe('tool call rail round two', () => {
  const flat = css.replaceAll(/\s+/g, ' ');

  test('a row and its selected state draw the ring inside the row, not past the rail clip', () => {
    expect(flat).toMatch(
      /\.cinder-tool-call-rail__row:focus-visible, \.cinder-tool-call-rail__hit:focus-visible \{[^}]*outline-offset: calc\(-1 \* var\(--cinder-ring-width\)\);[^}]*box-shadow: inset 0 0 0 var\(--cinder-ring-width\)/,
    );
    expect(flat).toMatch(
      /\[data-cinder-selected\] > \.cinder-tool-call-rail__row \{[^}]*box-shadow: inset 0 0 0 var\(--cinder-ring-width\)/,
    );
  });

  test('a narrow rail keeps the failure detail and its actions instead of hiding them', () => {
    const narrow = /@container cinder-tool-call-rail \(max-width: 28rem\) \{(.*)\n {2}\}\n/s.exec(
      css,
    )?.[1];
    expect(narrow).toBeDefined();
    expect(narrow).not.toContain('.cinder-tool-call-rail__failure');
  });

  test('every column track of a row may shrink, so zoomed text cannot overflow the rail', () => {
    const row = /\n {2}\.cinder-tool-call-rail__row \{[^}]*\}/.exec(css)?.[0] ?? '';
    const columns = /grid-template-columns:([^;]*);/
      .exec(row)?.[1]
      ?.replaceAll(/\s+/g, ' ')
      .replaceAll('( ', '(')
      .replaceAll(' )', ')')
      .trim();
    expect(columns).toMatch(/^minmax\(0, var\(--cinder-tool-call-rail-name-width/);
    expect(columns).toMatch(/minmax\(0, var\(--cinder-tool-call-rail-duration-width[^)]*\)\)$/);
  });

  test('the failure links box takes back its links negative end margin, so it does not overflow', () => {
    expect(declarationOf('.cinder-tool-call-rail__link', 'margin-inline')).toContain('-1');
    expect(declarationOf('.cinder-tool-call-rail__links', 'padding-inline-end')).toBe(
      'var(--cinder-space-1)',
    );
  });

  test('the summary toggle answers hover and press', () => {
    expect(flat).toContain('button.cinder-tool-call-rail__summary:hover');
    expect(flat).toContain('button.cinder-tool-call-rail__summary:active');
  });
});

describe('tool call rail column alignment', () => {
  test('a badged row keeps the shared name and input tracks; the name column grows to hold the badge', () => {
    // A badged name that spanned the name and input columns pushed that row's arguments into the
    // result column, about 130px right of the rows around it. The badge stays after the name
    // (COR-2438); the name column is measured wide enough for it instead.
    expect(css).not.toMatch(/__name\[data-cinder-badged\] \{\s*grid-column: 1 \/ 3/);
    expect(css).not.toMatch(/\[data-cinder-status='waiting'\] \.cinder-tool-call-rail__input \{/);
    const row = /\n {2}\.cinder-tool-call-rail__row \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(row.replaceAll(/\s+/g, ' ')).toContain('--_cinder-tool-call-rail-name-fit');
  });
});
