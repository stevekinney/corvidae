/**
 * Loupe audit round two, 2026-12-16: a Tooltip's wrapper was stretched to the width of a grid or
 * block cell, so a small trigger painted (and hit-tested) as a bar. The wrapper hugs its trigger
 * and never grows past its container. Layout cannot run here, so the test pins the rule.
 */
import { describe, expect, test } from 'bun:test';

const css = await Bun.file(new URL('./tooltip.css', import.meta.url)).text();

describe('tooltip wrapper size', () => {
  test('the wrapper fits its trigger and is capped at its container', () => {
    const start = css.indexOf('.cinder-tooltip-wrapper {');
    expect(start).toBeGreaterThan(-1);
    const body = css.slice(start, css.indexOf('}', start));
    expect(body).toContain('inline-size: fit-content;');
    expect(body).toContain('max-inline-size: 100%;');
    expect(body).toContain('min-inline-size: 0;');
  });
});
