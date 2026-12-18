import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse, type Rule } from 'postcss';

import { cinderSource } from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

/**
 * The popover's base rules used to load from an aggregator imported between `feed/feed.css` and
 * `file-upload/file-upload.css`. They now live in `popover/popover-surface.css`, imported from
 * `components.css` at that same position and from nowhere else. Keeping the position keeps the
 * cascade order against every competing rule, and the single import keeps the rules from being
 * served again by the sidecars that import `popover/popover.css`.
 */
const componentsStylesheet = resolve(import.meta.dir, 'components.css');
const surface = cinderSource('components', 'popover', 'popover-surface.css');
const IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s]+\.css)["']?/g;

/**
 * Each stylesheet `file` imports, by its path below a Cinder `components` directory
 * (`feed/feed.css`): core imports its own by relative path and a family workspace's by package
 * (`@lostgradient/feed/components/feed/feed.css`), and each names the same stylesheet.
 */
function importsOf(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  return [...source.matchAll(IMPORT)].map((match) => match[1]!.replace(/^.*?components\//, ''));
}

describe('popover surface stylesheet', () => {
  const entries = importsOf(componentsStylesheet);
  const at = entries.indexOf('popover/popover-surface.css');

  test('sits where the experimental aggregator sat: after feed.css, before file-upload.css', () => {
    expect(at).toBeGreaterThan(0);
    expect(entries[at - 1]).toBe('feed/feed.css');
    expect(entries[at + 1]).toBe('file-upload/file-upload.css');
  });

  test('the popover surface is a single cinder.components block', () => {
    const source = readFileSync(surface, 'utf8');
    expect(source.match(/^@layer cinder\.components \{/gm)).toHaveLength(1);
  });
});

/**
 * COR-3174: the fallback placement rules share (or beat) the specificity of
 * `.cinder-_floating-surface` and its docked-sheet rule, so whichever stylesheet a bundler emits
 * last wins. Loaded after the sheet rule, they turned a docked Combobox or Popover into a 9px
 * absolutely positioned strip, and an anchored one into an absolutely positioned panel that sat off
 * screen. The browser-fixture host's single shared bundle began carrying them once `all.css` joined
 * it.
 */
describe('popover surface fallback placement', () => {
  function placementFallbackRules(): Rule[] {
    const rules: Rule[] = [];
    parse(readFileSync(surface, 'utf8')).walkRules((rule) => {
      const positionsAbsolutely = rule.nodes.some(
        (node) => node.type === 'decl' && node.prop === 'position' && node.value === 'absolute',
      );
      if (positionsAbsolutely && rule.selector.includes('data-cinder-placement=')) rules.push(rule);
    });
    return rules;
  }

  test('finds the four anchored placement rules', () => {
    expect(placementFallbackRules()).toHaveLength(4);
  });

  test('applies only in browsers without the popover API', () => {
    for (const rule of placementFallbackRules()) {
      const guard = rule.parent;
      expect(guard?.type === 'atrule' && guard.name === 'supports' ? guard.params : null).toBe(
        'not selector(:popover-open)',
      );
    }
  });

  test('never applies to a docked sheet or a drawer', () => {
    for (const rule of placementFallbackRules()) {
      expect(rule.selector).toContain(':not([data-cinder-sheet])');
    }
  });
});
