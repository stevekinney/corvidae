import { describe, expect, test } from 'bun:test';

import { findGroupLabelFills } from './check-group-label-fill';

describe('group label fills', () => {
  test('reports the old DataList inset band once, at the rule', () => {
    const css = `@layer cinder.components {
      /* The day once sat on an inset band. */
      .cinder-data-list-group__header {
        border-block-end: var(--cinder-border-width) solid var(--cinder-border-muted);
        background: var(--cinder-surface-inset);
        background-color: red;
      }
    }`;
    expect(findGroupLabelFills(css)).toEqual([
      '3 - .cinder-data-list-group__header { background: var(--cinder-surface-inset); background-color: red }',
    ]);
  });

  test.each([
    'cinder-group-label',
    'cinder-group-label--ruled',
    'sample-group__header',
    'sample-group__label',
    'sample-group__heading',
    'sample-group-header',
    'sample-group-label',
    'sample-group-heading',
    'sample__section-title',
    'cinder-grouped-list__header',
  ])('reports a fill on %s, including in a state rule', (className) => {
    expect(
      findGroupLabelFills(`.scope > .${className}:hover { background-color: red }`),
    ).toHaveLength(1);
  });

  test.each(['--cinder-surface', '--cinder-surface-canvas', '--cinder-surface-raised'])(
    'allows %s only for a sticky label in the same rule',
    (token) => {
      const selector = '.cinder-tool-picker__group-heading';
      expect(
        findGroupLabelFills(`${selector} { position: sticky; background: var(${token}); }`),
      ).toEqual([]);
      expect(
        findGroupLabelFills(
          `${selector} { position: sticky } ${selector} { background: var(${token}) }`,
        ),
      ).toHaveLength(1);
    },
  );

  test.each(['var(--cinder-surface-inset)', 'var(--cinder-surface, red)', 'red'])(
    'rejects %s even on a sticky label',
    (fill) => {
      expect(
        findGroupLabelFills(`.cinder-group-label { position: sticky; background-color: ${fill} }`),
      ).toHaveLength(1);
    },
  );

  test('allows transparent and none, including with comments and priority', () => {
    expect(
      findGroupLabelFills(
        '.cinder-group-label { background: /* reset */ none; background-color: transparent !important }',
      ),
    ).toEqual([]);
  });

  test('checks selector lists only when every selector targets a label', () => {
    expect(
      findGroupLabelFills(
        '.cinder-grouped-list__header, .cinder-grouped-list__footer { background: red }',
      ),
    ).toEqual([]);
    expect(
      findGroupLabelFills('.cinder-group-label, .scope .thing-group-heading { background: red }'),
    ).toHaveLength(1);
    expect(
      findGroupLabelFills('.cinder-group-label :is(.badge, .chip) { background: red }'),
    ).toEqual([]);
    expect(
      findGroupLabelFills(':is(.cinder-group-label, .thing-group-heading) { background: red }'),
    ).toHaveLength(1);
    expect(findGroupLabelFills(':is(.cinder-group-label, .other) { background: red }')).toEqual([]);
  });

  test.each([
    '.cinder-card__header[data-cinder-tone="muted"]',
    '.cinder-stacked-list-item--band.cinder-stacked-list-item--group',
    '.cinder-side-navigation-group[data-cinder-contains-active] .cinder-side-navigation-group__label',
    '.cinder-side-navigation-group__heading',
    '.cinder-form-section__heading',
  ])('allows a background on %s', (selector) => {
    expect(findGroupLabelFills(`${selector} { background: var(--cinder-surface-inset) }`)).toEqual(
      [],
    );
  });
});
