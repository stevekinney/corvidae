/**
 * COR-2771: CSS chooses Table's stacked form by a size container query, from rules generated out of
 * `table-stack-rules.ts`. These hold `table.css` to that module, prove no layout waits on the
 * attributes script sets, and check the `<style>` a custom `stackBelow` brings.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { parse } from 'postcss';

import {
  stackStyle,
  stylesheetCoversLength,
} from '@lostgradient/table/components/table/table-stack-rules.ts';
import {
  containerRules,
  DEFAULT_QUERIES,
  stackDeclarations,
  stylesheetStackRules,
} from '@lostgradient/table/components/table/table-stack.test-support.ts';

const tableCss = await Bun.file(
  new URL('../../../../table/src/components/table/table.css', import.meta.url),
).text();
const dataTableCss = await Bun.file(
  new URL('../../../../data-table/src/components/data-table/data-table.css', import.meta.url),
).text();
const regularWeightSelector =
  ".cinder-table:not([data-cinder-stack-card]) .cinder-table__cell[data-cinder-weight='regular']";

describe('Table stacked forms in CSS', () => {
  test('table.css holds exactly the rules table-stack-rules.ts generates', () => {
    const generated = containerRules(stylesheetStackRules());
    expect(generated.length).toBeGreaterThan(40);
    expect(containerRules(tableCss).filter(([query]) => query.startsWith('cinder-table '))).toEqual(
      generated,
    );
  });

  test('no layout declaration waits on the attributes script sets', () => {
    for (const css of [tableCss, dataTableCss]) {
      const gated: string[] = [];
      parse(css).walkRules((rule) => {
        // The card's own CSS sets its title weight on first paint. Only the table-form
        // weight can use this hook.
        if (
          css === tableCss &&
          rule.selector.replace(/\s+/g, ' ') === regularWeightSelector &&
          rule.nodes.every((node) => node.type === 'decl' && node.prop === 'font-weight')
        ) {
          return;
        }
        if (/\[data-cinder-(stacked|stack-card)\]/.test(rule.selector)) gated.push(rule.selector);
      });
      expect(gated).toEqual([]);
    }
  });

  test('applies regular cell weight only outside the stacked card', () => {
    expect(declarationsFor(tableCss, regularWeightSelector).get('font-weight')).toBe(
      'var(--cinder-font-normal)',
    );
  });

  test('the size container is the table container, for a table that can stack', () => {
    const container = declarationsFor(
      tableCss,
      ".cinder-table-container:is( [data-cinder-fit], :has(.cinder-table__cell[data-cinder-controls]) ):not([data-cinder-stack-below='false'])",
    );
    expect(container.get('container')).toBe('cinder-table / inline-size');
  });

  test('the defaults stay 26rem for flat rows and 640px for the control layout', () => {
    const queries = new Set(
      containerRules(tableCss)
        .map(([query]) => query)
        .filter((query) => query.startsWith('cinder-table ')),
    );
    expect(queries).toEqual(new Set([DEFAULT_QUERIES.card, DEFAULT_QUERIES.control]));
    // The card form hides the header and draws flat rows; the control layout stacks the controls.
    expect(stackDeclarations(tableCss, 'card', ' > .cinder-table__header').get('clip-path')).toBe(
      'inset(50%)',
    );
    expect(
      stackDeclarations(tableCss, 'card', ' .cinder-table__body .cinder-table__row').get('display'),
    ).toBe('grid');
    expect(
      stackDeclarations(
        tableCss,
        'control',
        ' .cinder-table__body .cinder-table__cell[data-cinder-controls]',
      ).get('min-block-size'),
    ).toBe('2.75rem');
  });

  test('the column labels print from the server-rendered attribute', () => {
    expect(
      stackDeclarations(
        tableCss,
        'card',
        ' .cinder-table__body .cinder-table__cell[data-cinder-stack-label]::before',
      ).get('content'),
    ).toBe('attr(data-cinder-stack-label)');
  });

  test('labels the card title only on request and places selection on the title track', () => {
    const card = (suffix: string) => stackDeclarations(tableCss, 'card', suffix);
    const title = ' .cinder-table__body .cinder-table__cell[data-cinder-stack-title]';
    expect(card(`${title}::before`).get('content')).toBe('none');
    const labelSuffix = `[data-cinder-label-title]${title}[data-cinder-stack-label]::before`;
    let labelSelector = '';
    parse(tableCss).walkRules((rule) => {
      if (
        rule.selector.includes(':not([data-cinder-stack-below])') &&
        rule.selector.replace(/\s+/g, ' ').endsWith(labelSuffix)
      ) {
        labelSelector = rule.selector;
      }
    });
    expect(labelSelector).not.toBe('');
    const label = declarationsFor(tableCss, labelSelector);
    expect(label.get('content')).toBe('attr(data-cinder-stack-label)');
    expect(label.get('color')).toBe('var(--cinder-text-muted)');
    expect(label.get('font-size')).toBe('var(--cinder-text-sm)');
    expect(label.get('font-weight')).toBe('var(--cinder-font-normal)');
    expect(label.get('font-family')).toBe('var(--cinder-font-sans)');

    const row = ' .cinder-table__body .cinder-table__row';
    const selection = '.cinder-table__cell--selection';
    const cell = card(`${row} > ${selection}`);
    expect(cell.get('grid-row')).toBe('1');
    expect(cell.get('grid-column')).toBe('4');
    expect(cell.get('block-size')).toBe('0');
    expect(cell.get('align-items')).toBe('center');
    expect(cell.get('z-index')).toBe('1');
    // The room beside the control is its own margin, so the row's fields keep their width.
    expect(card(`${row}:has(> ${selection})`).has('padding-inline-end')).toBe(false);
    expect(cell.get('margin-inline')?.replaceAll(/\s+/g, ' ')).toBe(
      'var(--cinder-space-4) max(0px, var(--cinder-space-4) - var(--_cinder-table-row-inset-end, 0px))',
    );
    expect(card(' > .cinder-table__header').get('pointer-events')).toBe('none');
  });

  test('an explicit truncate stays clipped while an unmarked card value wraps', () => {
    const normal = stackDeclarations(
      tableCss,
      'card',
      ' .cinder-table__body .cinder-table__cell > *',
    );
    expect(normal.get('white-space')).toBe('normal');

    const truncated = stackDeclarations(
      tableCss,
      'card',
      ' .cinder-table__body .cinder-table__cell[data-cinder-truncate] > .cinder-table__cell-text',
    );
    expect(truncated.get('flex')).toBe('1 1 0');
    expect(truncated.get('overflow')).toBe('hidden');
    expect(truncated.get('text-overflow')).toBe('ellipsis');
    expect(truncated.get('white-space')).toBe('nowrap');
  });
});

describe('Table stackStyle for another stackBelow', () => {
  test.each(['480px', '20rem'])('keys the rules to %s, in the component layer', (length) => {
    const css = stackStyle(length);
    const layers: string[] = [];
    parse(css).walkAtRules('layer', (rule) => void layers.push(rule.params));
    expect(layers).toEqual(['cinder.components']);
    const queries = new Set(containerRules(css).map(([query]) => query));
    expect(queries).toEqual(new Set([`cinder-table not (min-width: ${length})`]));
    for (const [, , selector] of containerRules(css)) {
      expect(selector).toContain(`[data-cinder-stack-below='${length}']`);
    }
    // Server rendering escapes `<` in a style element's text, so the CSS has none.
    expect(css).not.toContain('<');
  });

  test('table.css already covers 640px, DataTable default; any other length is a style', () => {
    expect(stylesheetCoversLength('640px')).toBe(true);
    expect(stylesheetCoversLength('480px')).toBe(false);
    const rules = containerRules(tableCss);
    const explicit = "[data-cinder-stack-below='640px']";
    const combined = `:is(:not([data-cinder-stack-below]), ${explicit})`;
    const control = rules.filter(([, , selector]) =>
      selector.includes("[data-cinder-stack-form='control']"),
    );
    expect(control.length).toBeGreaterThan(0);
    for (const [, , selector] of control) expect(selector).toContain(combined);
    // Expanding the shared predicate must give the same rules as a standalone length.
    for (const length of ['640px', '480px']) {
      const scope = `[data-cinder-stack-below='${length}']`;
      const expanded = rules
        .filter(([, , selector]) => selector.includes(explicit))
        .map(([query, media, selector, declarations]) => [
          query.replace('640px', length),
          media,
          selector.replaceAll(combined, scope).replaceAll(explicit, scope),
          declarations,
        ]);
      expect(expanded).toEqual(containerRules(stackStyle(length)));
    }
  });
});
