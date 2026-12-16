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
