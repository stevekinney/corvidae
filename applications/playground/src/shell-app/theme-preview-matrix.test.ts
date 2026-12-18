/// <reference lib="dom" />
/**
 * The grid rule (`component-matrix-axes.ts`) decides from a schema alone which components get a
 * variant-by-size grid. This mounts every component it admits, every cell, the way the preview
 * does, so a component the rule admits but cannot draw from those props fails here rather than
 * showing "Not drawn" in the builder.
 */

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { dirname, join } from 'node:path';
import { flushSync, mount, unmount, type Component } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import { componentMatrix } from '../component-matrix-axes.ts';
import { discoverComponentDefinitions } from '../discover.ts';
import { cellProps, cellWords, matrixCells, valueWords } from './theme-preview-matrix-cells.ts';

setupHappyDom();

const definitions = await discoverComponentDefinitions();
const candidates = await Promise.all(
  definitions.map(async (definition) => {
    const schema = Bun.file(
      join(dirname(definition.source.manifestPath), definition.name, 'schema.json'),
    );
    if (!(await schema.exists())) return null;
    const matrix = componentMatrix(definition.name, await schema.json());
    return matrix === null ? null : { definition, matrix };
  }),
);
const admitted = candidates.filter((entry) => entry !== null);

afterEach(() => {
  document.body.replaceChildren();
});

describe('the grid every admitted component draws', () => {
  test('Button gets every variant at every size, and its loading state', () => {
    const button = admitted.find((entry) => entry.definition.name === 'button');
    expect(button?.matrix.rows?.prop).toBe('variant');
    expect(button?.matrix.columns?.values).toEqual(['xs', 'sm', 'md', 'lg']);
    expect(button?.matrix.states).toContain('loading');
  });

  for (const { definition, matrix } of admitted) {
    test(`${definition.name} draws every cell, with its words`, async () => {
      const module = (await import(definition.filePath)) as { default: unknown };
      const Drawn = module.default as Component<Record<string, unknown>>;
      const problems = spyOn(console, 'error');
      const warnings = spyOn(console, 'warn');
      try {
        for (const cell of matrixCells(matrix)) {
          const target = document.createElement('div');
          document.body.append(target);
          const instance = mount(Drawn, {
            target,
            props: cellProps(matrix, definition.name, 'grid', cell),
          });
          flushSync();
          expect(target.childElementCount).toBeGreaterThan(0);
          if (matrix.text !== 'none' || matrix.filled.some((slot) => slot !== 'id')) {
            // Shown, or the accessible name of a control that draws no words of its own.
            const names = [...target.querySelectorAll('[aria-label]')].map((node) =>
              node.getAttribute('aria-label'),
            );
            expect([target.textContent, ...names].join(' ')).toContain(
              cellWords(definition.name, cell),
            );
          }
          void unmount(instance);
        }
        expect(problems).not.toHaveBeenCalled();
        expect(warnings).not.toHaveBeenCalled();
      } finally {
        problems.mockRestore();
        warnings.mockRestore();
      }
    });
  }
});

describe('valueWords', () => {
  test('spells sizes out and puts other values in sentence case', () => {
    expect(['xs', 'md', 'soft-danger', 'primary'].map(valueWords)).toEqual([
      'Extra small',
      'Medium',
      'Soft danger',
      'Primary',
    ]);
  });
});
