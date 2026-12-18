/**
 * A stacked ListDetail follows the page: it grows with its content and holds no scroll box of its
 * own, so a phone never has a second, inner scroll, and a pane laid out beside the open one never
 * becomes a sideways scroll or a cut-off region (the chats page and the plugins page at 375px).
 * Asserted against the CSS source, as happy-dom computes no layout.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse, type Rule } from 'postcss';

const stylesheet = readFileSync(new URL('./list-detail.css', import.meta.url), 'utf8');

describe('stacked ListDetail follows the page', () => {
  test('the root grows with its content and has no scroll box', () => {
    let declarations: Record<string, string> | undefined;
    parse(stylesheet).walkRules((rule: Rule) => {
      if (
        rule.selector.replace(/\s+/g, ' ') ===
        ".cinder-list-detail:is([data-cinder-layout='stacked'], [data-cinder-layout='below'])"
      ) {
        declarations = {};
        rule.walkDecls((declaration) => {
          declarations![declaration.prop] = declaration.value;
        });
      }
    });
    expect(declarations?.['block-size']).toBe('auto');
    expect(declarations?.['max-block-size']).toBeUndefined();
    expect(declarations?.['overflow']).toBeUndefined();
    expect(declarations?.['overflow-x']).toBeUndefined();
    expect(declarations?.['overflow-y']).toBeUndefined();
  });
});
