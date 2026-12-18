/**
 * A stacked ListDetail grows with its content, but a parent that gives it a height bounds it: at
 * 375px the audit log's rows spilled out of a 24rem box and painted over the examples beneath it.
 * Asserted against the CSS source, as happy-dom computes no layout.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse, type Rule } from 'postcss';

const stylesheet = readFileSync(new URL('./list-detail.css', import.meta.url), 'utf8');

describe('stacked ListDetail honours a height its parent gives it', () => {
  test('the root is capped at its parent and scrolls inside the cap', () => {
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
    expect(declarations?.['max-block-size']).toBe('100%');
    expect(declarations?.['overflow-y']).toBe('auto');
    // A scrolling axis turns the other from visible to auto: left alone, a pane's wide content
    // scrolled the whole stacked list sideways (the chats page at 375px).
    expect(declarations?.['overflow-x']).toBe('hidden');
  });
});
