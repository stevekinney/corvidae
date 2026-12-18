import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { cinderSource } from '../cinder-source.test-support.ts';

/** A component's Svelte source, wherever its family keeps it. */
function componentSource(component: string): string {
  return cinderSource('components', component, `${component}.svelte`);
}

// Loupe audit round three, 2026-12-16: the cursor ring was 1px over a near-white selected fill.
describe('shared row-item selection and cursor', () => {
  const shared = readFileSync(resolve(import.meta.dir, '_row-item.css'), 'utf8');

  test('the cursor ring is the focus ring width', () => {
    expect(shared).toContain(
      'box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);',
    );
    expect(shared).not.toContain('inset 0 0 0 var(--cinder-border-width)');
  });

  test('a selected row takes the selected fill, not the hover tint', () => {
    const rule = shared.slice(shared.indexOf(".cinder-_row-item[aria-selected='true'],"));
    expect(rule.slice(0, rule.indexOf('}'))).toContain(
      'background: var(--cinder-selected-background);',
    );
  });
});

describe('shared row-item boundary', () => {
  test('suppresses a divider on both sides of a hovered row', () => {
    const shared = readFileSync(resolve(import.meta.dir, '_row-item.css'), 'utf8');

    expect(shared).toContain('.cinder-command-item');
    expect(shared).toContain(':hover::after');
    expect(shared).toMatch(/:has\(\s*\+ :is\(/);
    expect(shared).toMatch(/:hover::after[\s\S]*?visibility:\s*hidden/);
  });

  test('consumes the shared row divider marker instead of inferring sibling boundaries in CSS', () => {
    const shared = readFileSync(resolve(import.meta.dir, '_row-item.css'), 'utf8');

    expect(shared).toContain('[data-cinder-row-divider]::after');
  });

  test('is composed by the option-like families only', () => {
    const shared = readFileSync(resolve(import.meta.dir, '_row-item.css'), 'utf8');
    const floatingSurface = readFileSync(
      resolve(import.meta.dir, '_floating-surface.css'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(shared).toContain('.cinder-_row-item');
    expect(shared).toContain('.cinder-_option-row');
    // The primitive owns the shared option-row padding, tuned once here.
    expect(shared).toContain('padding: var(--cinder-space-1-5) var(--cinder-space-2);');
    expect(floatingSurface).not.toContain('.cinder-_option-row');
    for (const family of ['dropdown-item', 'command-item', 'navigation-item']) {
      expect(readFileSync(componentSource(family), 'utf8')).toContain('cinder-_row-item');
    }
    for (const family of ['combobox', 'autocomplete', 'multi-select', 'transfer-list']) {
      expect(readFileSync(componentSource(family), 'utf8')).toContain('cinder-_option-row');
    }
    for (const family of [
      'selectable-row',
      'stacked-list-item',
      'grid-list-item',
      'choice-grid-item',
      'tree-item',
    ]) {
      expect(readFileSync(componentSource(family), 'utf8')).not.toContain('cinder-_row-item');
    }
  });
});
