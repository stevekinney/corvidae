import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

import { css, readTokenValue } from '@lostgradient/tokens/test/contrast-values';

import { cinderPath } from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

describe('--cinder-type-tab-size (declaration, value, usage)', () => {
  it('is declared in tokens-base.css', () => {
    expect(() => readTokenValue(css, '--cinder-type-tab-size')).not.toThrow();
  });

  it('resolves to a positive integer', () => {
    const value = readTokenValue(css, '--cinder-type-tab-size');
    expect(value).toMatch(/^\d+$/);
    expect(Number.parseInt(value, 10)).toBeGreaterThan(0);
  });

  it('is consumed by every surface it documents itself as backing', () => {
    const consumers = [
      '../../../input/src/components/input/input.css',
      '../../../textarea/src/components/textarea/textarea.css',
      '../../../code-block/src/components/code-block/code-block.css',
    ];
    for (const relativePath of consumers) {
      const consumerCss = readFileSync(cinderPath(relativePath, import.meta.url), 'utf8');
      expect(consumerCss).toContain('var(--cinder-type-tab-size)');
    }
  });
});
