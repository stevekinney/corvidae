/**
 * Loupe audit round three, 2026-12-16: eleven reviewers could not tell a disabled field from an
 * enabled one in dark. The fill (a few levels of 255 from raised), the edge (36% against 38%) and an
 * empty field's missing text all read alike, and the fill cannot step further without the page and
 * the field swapping places. A disabled field therefore draws a dashed edge, the one cue that does
 * not depend on a tone. `_input-frame.css` lists every text-entry frame in one rule.
 *
 * The cascade cannot be evaluated here, so these read the stylesheets: every rule that paints a
 * field's disabled fill and edge must be named in the dashed rule.
 *
 * Catches: a new field that paints the disabled edge and is left out of the dashed list.
 * Review on 2027-03-15: it stays only if it has caught a field by then.
 */
import { describe, expect, test } from 'bun:test';

const SHARED = new URL(import.meta.resolve('@lostgradient/foundation/components/_input-frame.css'));

/** The stylesheets of the fields that draw their own boxed edge. */
const FIELD_STYLESHEETS = [
  '../../../input/src/components/input/input.css',
  '../../../textarea/src/components/textarea/textarea.css',
  '../../../select/src/components/select/native-select.css',
  '../../../multi-select/src/components/multi-select/multi-select.css',
  '../../../combobox/src/components/combobox/combobox.css',
  '../../../tag-input/src/components/tag-input/tag-input.css',
  '../../../date-range-field/src/components/date-range-field/date-range-field.css',
  '../../../date-picker/src/components/date-picker/date-picker.css',
] as const;

/** Rules that paint the disabled edge without being a field's box, with the reason. */
const NOT_A_FIELD_BOX = new Set([
  // The host wraps an input inside an addon group and paints no box of its own.
  '.cinder-input-host[data-disabled]',
  // A 1.125rem checkbox box: a dashed 1px edge on it reads as a broken square.
  '.cinder-multi-select__checkbox-box[data-cinder-disabled]',
  // A chip inside a disabled tag field repaints flat on the field's own dashed edge.
  '.cinder-tag-input[data-disabled] .cinder-tag-input__chip',
  // A preset chip is a button beside the date boxes; it wears the disabled control fill and edge
  // so a disabled range reads as one control, but it is not a box text is typed into.
  '.cinder-date-range-field__preset-btn:disabled',
]);

function selectorsOf(prelude: string): string[] {
  return prelude
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(',')
    .map((selector) => selector.replace(/\s+/g, ' ').trim())
    .filter((selector) => selector !== '');
}

/** Every `selector { body }` pair that has no nested block, comments removed. */
function rulesOf(source: string): Array<{ selectors: string[]; body: string }> {
  const rules: Array<{ selectors: string[]; body: string }> = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({ selectors: selectorsOf(match[1]!), body: match[2]! });
  }
  return rules;
}

const shared = await Bun.file(SHARED).text();
const dashed = new Set(
  rulesOf(shared)
    .filter((rule) => /border-style:\s*dashed;/.test(rule.body))
    .flatMap((rule) => rule.selectors),
);

describe('a disabled text-entry field draws a dashed edge', () => {
  test('the shared rule lists the frame and the common fields', () => {
    expect(dashed.has('.cinder-_input-frame:disabled')).toBe(true);
    expect(dashed.has('.cinder-input:disabled')).toBe(true);
    expect(dashed.has('.cinder-textarea:disabled')).toBe(true);
    expect(dashed.has('.cinder-select:disabled')).toBe(true);
  });

  // Loupe audit round four, 2026-12-17: the disabled NumberInput, ColorField and JSON editor kept a
  // solid edge because their frame's `border: ... solid` shorthand has the same specificity as the
  // single-class disabled selector and comes later in the layer. The doubled class beats it.
  test('the input group and the JSON editor frame win over their own border shorthand', () => {
    expect(dashed.has('.cinder-input-group.cinder-input-group--disabled')).toBe(true);
    expect(dashed.has('.cinder-code-editor__input.cinder-code-editor__input--disabled')).toBe(true);
    expect(dashed.has('.cinder-json-editor__input.cinder-json-editor__input--disabled')).toBe(true);
  });

  for (const path of FIELD_STYLESHEETS) {
    test(`${path.split('/').at(-1)}: every disabled field box is in the dashed rule`, async () => {
      const source = await Bun.file(new URL(path, import.meta.url)).text();
      const paintsDisabledEdge = rulesOf(source).filter((rule) =>
        rule.body.includes('border-color: var(--cinder-control-border-disabled);'),
      );
      expect(paintsDisabledEdge.length, `${path} paints a disabled edge`).toBeGreaterThan(0);
      const missing = paintsDisabledEdge
        .flatMap((rule) => rule.selectors)
        .filter((selector) => !NOT_A_FIELD_BOX.has(selector) && !dashed.has(selector));
      expect(missing, 'selectors that paint the disabled edge but are not dashed').toEqual([]);
    });
  }
});
