import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { cinderSource } from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

/** A component's stylesheet, in core or the family workspace that holds it. */
const stylesheet = (name: string): string => cinderSource('components', name, `${name}.css`);
const STYLES_DIR = dirname(
  new URL(import.meta.resolve('@lostgradient/foundation/components/json-highlight.css')).pathname,
);

// diff-viewer and review-editor moved to @lostgradient/editor (see
// documentation/decisions/package-boundaries.md); their audit entries moved with them
// and are no longer part of this package's source tree.
const auditedFiles = [
  stylesheet('badge'),
  stylesheet('button'),
  stylesheet('chip'),
  stylesheet('dropdown'),
  join(STYLES_DIR, 'json-highlight.css'),
];

const forbiddenStatusMixPattern =
  /color-mix\((?:(?!;).|\r|\n)*?var\(\s*--cinder-(info|success|warning|danger)\s*(?:[,)\s])/m;

function declarationValue(source: string, token: string): string {
  const match = source.match(new RegExp(`${token}:\\s*([^;]+);`));
  if (!match?.[1]) throw new Error(`Missing ${token} declaration`);
  return match[1];
}

describe('status token usage', () => {
  test('audited files do not mix solid status tokens into soft surfaces', async () => {
    const failures: string[] = [];

    for (const file of auditedFiles) {
      const source = await readFile(file, 'utf-8');

      if (forbiddenStatusMixPattern.test(source)) {
        failures.push(file);
      }
    }

    expect(failures).toEqual([]);
  });

  test('chip variants use semantic status triples directly', async () => {
    const chipSource = await readFile(stylesheet('chip'), 'utf-8');

    // Accent lives under its own domain rather than `status.*`: it is a brand
    // colour, not a status, and CIN-33 kept that distinction in the names.
    const soft = (variant: string) =>
      variant === 'accent' ? '--cinder-accent' : `--cinder-status-${variant}`;

    for (const status of ['neutral', 'accent', 'success', 'warning', 'danger', 'info']) {
      expect(chipSource).toContain(`var(${soft(status)}-background)`);
      expect(chipSource).toContain(`var(${soft(status)}-text)`);
      // The neutral chip is filled with no edge (COR-2312), so it reads no border token.
      if (status !== 'neutral') expect(chipSource).toContain(`var(${soft(status)}-border)`);
    }

    const neutral = chipSource.match(
      /\.cinder-chip\[data-cinder-variant='neutral'\]\s*\{([^}]*)\}/,
    );
    expect(declarationValue(neutral?.[1] ?? '', 'border-color')).toBe('transparent');
  });

  // COR-1552: a Badge draws no visible outline. Its border is still there, so the box
  // keeps the same size, but each variant paints it in its own background. The
  // `--cinder-status-*-border` tokens are untouched, because Chip and the danger Button
  // read them and the stop button's hover paints one over its background.
  test("each Badge variant's border-color is its own background token", async () => {
    const badgeSource = await readFile(stylesheet('badge'), 'utf-8');
    const soft = (variant: string) =>
      variant === 'accent' ? '--cinder-accent' : `--cinder-status-${variant}`;

    // Info is neutral (COR-2314): the info Badge shares the neutral rule and its tokens.
    const painted = (variant: string) => soft(variant === 'info' ? 'neutral' : variant);

    for (const variant of ['neutral', 'accent', 'success', 'warning', 'danger', 'info']) {
      // The selector may sit in a list with another variant's selector before the brace.
      const rule = badgeSource.match(
        new RegExp(`\\.cinder-badge\\[data-cinder-variant='${variant}'\\][^{}]*\\{([^}]*)\\}`),
      );
      expect(rule?.[1], `${variant} rule`).toBeDefined();
      const body = rule?.[1] ?? '';
      expect(declarationValue(body, 'background')).toBe(`var(${painted(variant)}-background)`);
      expect(declarationValue(body, 'color')).toBe(`var(${painted(variant)}-text)`);
      expect(declarationValue(body, 'border-color')).toBe(`var(${painted(variant)}-background)`);
    }

    const critical = badgeSource.match(
      /\.cinder-badge\[data-cinder-severity='critical'\]\s*\{([^}]*)\}/,
    );
    const criticalBody = critical?.[1] ?? '';
    // Prettier may wrap the nested `var()`, so compare ignoring whitespace.
    const unspaced = (value: string) => value.replace(/\s+/g, '');
    expect(unspaced(declarationValue(criticalBody, 'border-color'))).toBe(
      unspaced(declarationValue(criticalBody, 'background')),
    );
    for (const variant of ['neutral', 'accent', 'success', 'warning', 'danger', 'info']) {
      const outline = badgeSource.match(
        new RegExp(
          `\\.cinder-badge\\[data-cinder-appearance='outlined'\\]\\[data-cinder-variant='${variant}'\\][^{}]*\\{([^}]*)\\}`,
        ),
      );
      expect(declarationValue(outline?.[1] ?? '', 'border-color')).toBe(
        `var(${painted(variant)}-border)`,
      );
    }

    const criticalOutline = badgeSource.match(
      /\.cinder-badge\[data-cinder-appearance='outlined'\]\[data-cinder-severity='critical'\]\s*\{([^}]*)\}/,
    );
    expect(declarationValue(criticalOutline?.[1] ?? '', 'border-color')).toBe(
      'var(--cinder-status-danger-border)',
    );
  });

  test('derived status tiers retain the polarity-aware relative-color formula', async () => {
    const tokens = await readFile(
      Bun.resolveSync('@lostgradient/tokens/tokens-base.css', import.meta.dir),
      'utf-8',
    );
    for (const status of ['info', 'success', 'warning', 'danger']) {
      const muted = declarationValue(tokens, `--cinder-status-${status}-muted`);
      const subtle = declarationValue(tokens, `--cinder-status-${status}-subtle`);
      expect(muted).toContain(`var(--cinder-status-${status}-solid)`);
      expect(muted).toContain('var(--cinder-surface)');
      expect(muted).toContain('36%');
      expect(subtle).toContain(`var(--cinder-status-${status}-solid)`);
      expect(subtle).toContain('var(--cinder-text-default)');
      expect(subtle).toContain('36%');
    }
  });
});
