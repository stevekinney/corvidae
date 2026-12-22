/**
 * iOS Safari zooms the page when a text-entry control under 16px takes focus. Foundation declares
 * one private property, `--_cinder-field-text-floor`: nothing on a fine pointer and 16px under
 * `(pointer: coarse)`. A control sets its text as `max(<its size>, var(--_cinder-field-text-floor))`,
 * so desktop sizes are unchanged and a new field gets the floor by reading one property.
 *
 * These pin the CSS shape, because the media query cannot be evaluated here. The sweep fails when
 * a rule that styles a text-entry element sets its text size without the property.
 *
 * Catches a new field that would make iOS zoom the page on focus (Loupe audit decisions,
 * 2026-12-15). Nightly slow lane. Review on 2027-03-15: it stays only if it has caught a field by
 * then.
 */
import { Glob } from 'bun';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

// Either spelling counts: with a fallback, `var(--_cinder-field-text-floor, 0px)`, or without.
const FLOOR = 'var(--_cinder-field-text-floor';
const packages = join(import.meta.dir, '..', '..', '..');
// The field text floor is declared in the foundation package's stylesheet.
const foundation = await Bun.file(
  join(packages, 'foundation', 'src', 'styles', 'foundation.css'),
).text();

/** Rules whose selector names a text-entry control that is not named `*input`, `*textarea`, `*select`. */
const NAMED_CONTROLS: Array<[file: string, selector: string]> = [
  ['select/src/components/select/native-select.css', '.cinder-select.select-variant-inline'],
  ['multi-select/src/components/multi-select/multi-select.css', '.cinder-multi-select__summary'],
  ['multi-select/src/components/multi-select/multi-select.css', '.cinder-multi-select__filter'],
  ['time-field/src/components/time-field/time-field.css', '.cinder-time-field__timezone'],
  [
    'phone-input/src/components/phone-input/phone-input.css',
    '.cinder-phone-input__country-summary',
  ],
  [
    'shortcut-field/src/components/shortcut-field/shortcut-field.css',
    '.cinder-shortcut-field__control',
  ],
  ['inspector/src/components/inspector-row/inspector-row.css', '.cinder-inspector-row__field'],
  [
    'invocation-rule-builder/src/components/invocation-rule-builder/invocation-rule-builder.css',
    '.cinder-invocation-rule-builder__condition-value',
  ],
  ['grouped-list/src/components/grouped-list/grouped-list.css', '.cinder-grouped-list__add-input'],
  [
    'data-grid/src/components/data-grid/data-grid.css',
    '.cinder-data-grid__cell[data-cinder-editing] .cinder-data-grid__cell-editor-input',
  ],
  ['date-picker/src/components/date-picker/date-picker.css', '.cinder-date-picker__input'],
  ['date-picker/src/components/date-picker/date-picker.css', '.cinder-date-picker__time-input'],
];

/** A size that is already 16px or more, so no floor is needed. */
const LARGE_ENOUGH = /--cinder-text-(?:lg|xl|2xl|3xl|4xl|5xl)\b|^\s*(?:1(?:\.\d+)?|[2-9])rem\s*$/;

interface Rule {
  selector: string;
  body: string;
}

function rulesIn(source: string): Rule[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Rule[] = [];
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1]?.trim() ?? '';
    if (selector.startsWith('@')) continue;
    rules.push({ selector, body: match[2] ?? '' });
  }
  return rules;
}

/** The text-size declaration of a rule, if it sets one. */
function textSize(body: string): string | undefined {
  const declarations = [...body.matchAll(/(?:^|[;\s])font-size:\s*([^;]+);/g)];
  return declarations.at(-1)?.[1];
}

/** True when the last compound of a selector names a text-entry element. */
function stylesATextEntry(selector: string): boolean {
  return selector.split(',').some((part) => {
    const compound =
      part
        .trim()
        .split(/[\s>+~]+/)
        .at(-1) ?? '';
    const base = compound.replace(/(?:\[[^\]]*\]|::?[\w-]+(?:\([^)]*\))?)+$/, '');
    if (/^(?:input|textarea|select)$/.test(base)) return true;
    return /^\.[\w-]*(?:__|-)(?:[\w-]*-)?(?:input|textarea|select)$|^\.cinder-(?:input|textarea|select)$/.test(
      base,
    );
  });
}

const sources: Array<{ path: string; text: string }> = [];
for await (const path of new Glob('*/src/**/*.{css,svelte}').scan({
  cwd: packages,
})) {
  if (/examples|fixture|node_modules|\.test\./.test(path)) continue;
  const text = await Bun.file(join(packages, path)).text();
  const styles = path.endsWith('.svelte')
    ? [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1] ?? '')
    : [text];
  if (styles.length > 0) sources.push({ path, text: styles.join('\n') });
}

/** The body of the one `@media (pointer: coarse)` block in foundation.css. */
function coarseBlock(): string {
  const start = foundation.indexOf('@media (pointer: coarse)');
  expect(start).toBeGreaterThan(-1);
  const open = foundation.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < foundation.length; index += 1) {
    if (foundation[index] === '{') depth += 1;
    if (foundation[index] === '}') {
      depth -= 1;
      if (depth === 0) return foundation.slice(open + 1, index);
    }
  }
  throw new Error('unterminated (pointer: coarse) block');
}

describe('the text-entry floor property', () => {
  test('a fine pointer sets no floor and a coarse pointer sets 16px', () => {
    expect(foundation).toMatch(/:root\s*\{[^}]*--_cinder-field-text-floor:\s*0px;/);
    expect(coarseBlock()).toContain('--_cinder-field-text-floor: 1rem;');
  });

  test('every text-entry control reads it', () => {
    const offenders: string[] = [];
    for (const { path, text } of sources) {
      for (const { selector, body } of rulesIn(text)) {
        if (!stylesATextEntry(selector)) continue;
        const size = textSize(body);
        if (size === undefined || size.includes(FLOOR) || LARGE_ENOUGH.test(size)) continue;
        // `inherit` is a size too: it must be floored as `max(1em, ...)`.
        offenders.push(`${path}  ${selector}  font-size: ${size}`);
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
  });

  test('the named controls that the naming sweep cannot see read it too', async () => {
    const offenders: string[] = [];
    for (const [file, selector] of NAMED_CONTROLS) {
      const text = await Bun.file(join(packages, file)).text();
      const rule = rulesIn(text).find((candidate) => candidate.selector === selector);
      expect(rule, `${file} has a ${selector} rule`).toBeDefined();
      const size = textSize(rule?.body ?? '');
      if (size === undefined || !size.includes(FLOOR)) offenders.push(`${file}  ${selector}`);
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
  });
});
