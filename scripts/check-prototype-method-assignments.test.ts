import { describe, expect, test } from 'bun:test';

import { domPrototypeAssignments } from './check-prototype-method-assignments';

// Built by concatenation so this file does not trip the guard it tests.
const PROTOTYPE = ['proto', 'type'].join('');
const prototype = (constructor: string, name: string): string =>
  `${constructor}.${PROTOTYPE}.${name}`;

describe('DOM prototype method assignments', () => {
  test('flags a stub and its assign-back restore on DOM prototypes', () => {
    const source = [
      `const original = ${prototype('HTMLElement', 'getBoundingClientRect')};`,
      `${prototype('HTMLElement', 'getBoundingClientRect')} = () => new DOMRect();`,
      `  ${prototype('HTMLElement', 'getBoundingClientRect')} = original;`,
      `${prototype('Element', 'scrollIntoView')} = function (this: Element) {};`,
      `window.${prototype('HTMLAnchorElement', 'click')} = click;`,
      `${prototype('SVGGraphicsElement', 'getBBox')}= measure;`,
      `globalThis.${prototype('Node', 'contains')} = contains;`,
    ].join('\n');
    expect(domPrototypeAssignments(source)).toEqual([2, 3, 4, 5, 6, 7]);
  });

  test('ignores comparisons, reads, comments, and non-DOM prototypes', () => {
    const source = [
      `expect(${prototype('HTMLElement', 'focus')} === original).toBe(true);`,
      `if (${prototype('Element', 'matches')} == null) return;`,
      `// ${prototype('HTMLElement', 'focus')} = original is what the guard rejects.`,
      ` * ${prototype('HTMLElement', 'focus')} = original`,
      `${prototype('Virtualizer', 'getVirtualItems')} = original;`,
      `${prototype('Set', 'has')} = has;`,
      `${prototype('MyHTMLElementLike', 'focus')} = focus;`,
      `stubPrototypeMethod(HTMLElement.${PROTOTYPE}, 'focus', focus);`,
    ].join('\n');
    expect(domPrototypeAssignments(source)).toEqual([]);
  });
});
