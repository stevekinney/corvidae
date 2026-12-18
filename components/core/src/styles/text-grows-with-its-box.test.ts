/**
 * Loupe UI-223: a box that holds text must grow when the text is enlarged, so each of these rules
 * sets a floor (`min-block-size`) and never a fixed `block-size` or `height`, which clips the label
 * at 200% text size. The packages/component-tooling `check-component-fixed-text-height` ratchet
 * stops a new fixed-height text box from appearing; these pin the sites it was fixed at.
 */
import { describe, expect, test } from 'bun:test';
import { parse } from 'postcss';

const sites: ReadonlyArray<readonly [file: string, selector: string]> = [
  ['../../../calendar/src/components/calendar/calendar.css', '.cinder-calendar__day'],
  ['../../../calendar/src/components/calendar/calendar.css', '.cinder-calendar__header'],
  [
    '../../../event-calendar/src/components/event-calendar/event-calendar.css',
    '.cinder-event-calendar__day',
  ],
  [
    '../../../floating-action/src/components/floating-action/floating-action.css',
    ".cinder-floating-action[data-cinder-size='sm']",
  ],
  [
    '../../../floating-action/src/components/floating-action/floating-action.css',
    ".cinder-floating-action[data-cinder-size='md']",
  ],
  [
    '../../../floating-action/src/components/floating-action/floating-action.css',
    ".cinder-floating-action[data-cinder-size='lg']",
  ],
  ['../../../kbd/src/components/kbd/kbd.css', '.cinder-kbd'],
  ['../../../kbd/src/components/kbd/kbd.css', ".cinder-kbd[data-cinder-size='sm']"],
  ['../../../kbd/src/components/kbd/kbd.css', ".cinder-kbd[data-cinder-size='md']"],
  [
    '../../../kbd/src/components/kbd/kbd.css',
    '.cinder-button .cinder-kbd, .cinder-button .cinder-kbd[data-cinder-size]',
  ],
  [
    '../../../navigation-bar/src/components/navigation-bar/navigation-bar.css',
    '.cinder-navigation-bar',
  ],
  ['../../../pin-input/src/components/pin-input/pin-input.css', '.cinder-pin-input__segment'],
  [
    '../../../choice-grid/src/components/choice-grid-item/choice-grid-item.css',
    ".cinder-choice-grid-item[data-cinder-size='sm']",
  ],
  ['../../../data-grid/src/components/data-grid/data-grid.css', '.cinder-data-grid__sort-priority'],
];

/** The declared properties of every rule whose normalised selector list equals `selector`. */
async function declaredProperties(file: string, selector: string): Promise<string[]> {
  const source = await Bun.file(
    new URL(file.startsWith('../') ? file : `../components/${file}`, import.meta.url),
  ).text();
  const properties: string[] = [];
  parse(source).walkRules((rule) => {
    if (rule.selector.replace(/\s+/g, ' ').trim() !== selector) return;
    rule.walkDecls((declaration) => {
      if (declaration.parent === rule) properties.push(declaration.prop);
    });
  });
  return properties;
}

describe('boxes that hold text set a floor, not a fixed height', () => {
  for (const [file, selector] of sites) {
    test(`${selector} in ${file}`, async () => {
      const properties = await declaredProperties(file, selector);
      expect(properties, 'the rule exists').not.toEqual([]);
      expect(properties).toContain('min-block-size');
      expect(properties).not.toContain('block-size');
      expect(properties).not.toContain('height');
    });
  }
});
