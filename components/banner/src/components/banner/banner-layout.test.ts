/**
 * A Banner's actions sit at the inline end of the message row on a wide banner and drop under the
 * message below 560px of the banner's own width (owner decision 2026-11-13, reversing COR-2314's
 * actions-under-the-message at every width); the message keeps the 90-character readable measure and never ends on a lone word, and a button
 * label never wraps. happy-dom does not compute styles from stylesheets, so the layout is pinned
 * against the CSS source, as `callout.test.ts` does for Callout, and measured in a browser by
 * `components/banner/browser/tests/banner-actions-layout.playwright.ts`.
 */

import { describe, expect, test } from 'bun:test';
import { parse } from 'postcss';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = await Bun.file(new URL('./banner.css', import.meta.url)).text();

/** The declarations of a rule nested in one at-rule, such as a container or media query. */
function atRuleDeclarations(name: string, params: string, selector: string): Map<string, string> {
  const found = new Map<string, string>();
  parse(css).walkAtRules(name, (atRule) => {
    if (atRule.params !== params) return;
    atRule.walkRules((rule) => {
      if (rule.selector.replace(/\s+/g, ' ').trim() !== selector) return;
      rule.walkDecls((declaration) => {
        found.set(declaration.prop, declaration.value);
      });
    });
  });
  return found;
}

describe('Banner layout', () => {
  test('a stacked feature banner puts its dismiss button in the top trailing corner', () => {
    // The dismiss button is last in the document (UI-118) and the grid places it on the title's
    // line, in a column of its own, so it is not detached from the title on a phone.
    const dismiss = atRuleDeclarations(
      'container',
      'cinder-banner (max-width: 34.99rem)',
      ".cinder-banner[data-cinder-variant='feature'] > .cinder-banner__dismiss",
    );
    expect(dismiss.get('grid-row')).toBe('1');
    expect(dismiss.get('grid-column')).toBe('3');
  });

  test('the glyph, the message, the actions and the dismiss button share the first row', () => {
    const root = declarationsFor(css, '.cinder-banner');
    expect(root.get('display')).toBe('grid');
    expect(root.get('grid-template-columns')).toBe('auto minmax(0, 1fr) auto auto');
    expect(declarationsFor(css, '.cinder-banner__icon').get('grid-row')).toBe('1');
    expect(declarationsFor(css, '.cinder-banner__content').get('grid-row')).toBe('1');
    expect(declarationsFor(css, '.cinder-banner__dismiss').get('grid-row')).toBe('1');
  });

  test('the glyph is an inline box on the message baseline, centred on the capitals', () => {
    expect(declarationsFor(css, '.cinder-banner__icon').get('display')).toBe('block');
    expect(declarationsFor(css, '.cinder-banner__icon').get('block-size')).toBeUndefined();
    const glyph = declarationsFor(css, '.cinder-banner__icon > :where(svg)');
    expect(glyph.get('display')).toBe('inline-block');
    expect(glyph.get('block-size')).toBe('1rem');
    expect(glyph.get('vertical-align')).toBe('round(calc(0.5cap - 0.5rem), 1px)');
  });

  test('the message keeps the 90ch readable measure and never ends on a lone word', () => {
    const content = declarationsFor(css, '.cinder-banner__content');
    expect(content.get('max-inline-size')).toBe('90ch');
    expect(content.get('text-wrap')).toBe('pretty');
  });

  test('beside a wide action the glyph and text are centered as one group', () => {
    const group = atRuleDeclarations(
      'supports',
      '(grid-template-columns: subgrid)',
      '.cinder-banner__message',
    );
    expect(group.get('grid-template-columns')).toBe('subgrid');
    expect(group.get('grid-column')).toBe('1 / 3');
    const beside =
      ".cinder-banner:has(> .cinder-banner__actions):not( :has(> .cinder-banner__actions[data-cinder-stacked='true']) )";
    const inline = atRuleDeclarations(
      'container',
      'cinder-banner (min-width: 35rem)',
      `${beside} > .cinder-banner__message`,
    );
    expect(inline.get('align-self')).toBe('center');
  });

  test('the banner is its own inline-size container, with a track for the trailing actions', () => {
    const root = declarationsFor(css, '.cinder-banner');
    expect(root.get('container-type')).toBe('inline-size');
    expect(root.get('container-name')).toBe('cinder-banner');
    expect(declarationsFor(css, '.cinder-banner__dismiss').get('grid-column')).toBe('4');
  });

  test('on a wide banner the actions sit at the inline end of the message row, on one line', () => {
    const actions = declarationsFor(css, '.cinder-banner > .cinder-banner__actions');
    expect(actions.get('grid-row')).toBe('1');
    expect(actions.get('grid-column')).toBe('3');
    expect(actions.get('display')).toBe('flex');
    expect(actions.get('flex-wrap')).toBe('nowrap');
    expect(actions.get('justify-self')).toBe('end');
    expect(actions.get('align-self')).toBe('center');
  });

  test('below 560px of its own width the actions drop under the message in a row that wraps', () => {
    const narrow = atRuleDeclarations(
      'container',
      'cinder-banner (max-width: 34.99rem)',
      '.cinder-banner > .cinder-banner__actions',
    );
    expect(narrow.get('grid-row')).toBe('2');
    expect(narrow.get('grid-column')).toBe('2');
    expect(narrow.get('flex-wrap')).toBe('wrap');
    expect(narrow.get('justify-self')).toBe('start');
    expect(narrow.get('margin-inline-start')).toBe('0');
  });

  test('stackActions puts each action on its own full-width line under the message on a narrow banner', () => {
    // The phone breakpoint (640px) less the banner's 2rem of inline padding: a size query measures
    // the content box, so a full-width banner switches at the same viewport width it always did.
    expect(css).not.toMatch(/@media[^{]*width/);
    const stacked = atRuleDeclarations(
      'container',
      'cinder-banner (max-width: 37.99rem)',
      ".cinder-banner > .cinder-banner__actions[data-cinder-stacked='true']",
    );
    expect(stacked.get('grid-row')).toBe('2');
    expect(stacked.get('grid-column')).toBe('2');
    expect(stacked.get('flex-direction')).toBe('column');
    expect(stacked.get('inline-size')).toBe('100%');
  });

  test('the feature variant takes the shared actions layout wide, and only re-spans it when narrow', () => {
    // COR-2441: below 560px the feature banner's art column is 2rem and the actions start under the
    // art's left edge, so the narrow block spans them across it; nothing outside the container
    // query sets the feature banner's actions.
    const outside = css.replace(/@container cinder-banner[^{]*\{[\s\S]*?\n {2}\}\n/g, '');
    expect(outside).not.toContain("[data-cinder-variant='feature'] > .cinder-banner__actions");
    expect(css).toMatch(
      /@container cinder-banner \(max-width: 34\.99rem\)\s*\{[\s\S]*?\.cinder-banner\[data-cinder-variant='feature'\] > \.cinder-banner__actions\s*\{[^}]*grid-column: 1 \/ -1;/,
    );
  });

  // The ink is the letters: the line's own air (half of what its height leaves beside the
  // capitals) came off neither side, so the capitals stood about 17px under the top border and the
  // button 13px over the bottom one. Callout's round-one inset, applied to Banner.
  test('the capitals stand as far under the top border as the last ink stands over the bottom one', () => {
    const base = declarationsFor(css, '.cinder-banner');
    expect(base.get('--_cinder-banner-inset')).toBe('var(--cinder-space-3)');
    expect(base.get('padding-block')).toBe('var(--_cinder-banner-inset)');

    const ink = declarationsFor(css, ".cinder-banner:not([data-cinder-variant='feature'])");
    expect(ink.get('--_cinder-banner-first-air')).toBe('calc((1lh - 1cap) / 2)');
    expect(ink.get('--_cinder-banner-last-air')).toBe('calc((1lh - 1cap) / 2)');
    // The inset is rounded to a whole pixel, so the first line and the glyph beside it sit on the
    // pixel grid; the unrounded declaration before it is the fallback.
    // Prettier wraps the long value across lines, so compare it without whitespace.
    expect(ink.get('padding-block-start')?.replaceAll(/\s+/g, '')).toBe(
      'round(calc(var(--_cinder-banner-inset)-var(--_cinder-banner-first-air)),1px)',
    );

    // With no action row the last ink is the text, so its air comes off the bottom too; an action
    // row ends in a button face, which has none to take out.
    const bare = declarationsFor(
      css,
      ".cinder-banner:not([data-cinder-variant='feature']):not(:has(> .cinder-banner__actions))",
    );
    expect(bare.get('padding-block-end')).toBe(
      'calc(var(--_cinder-banner-inset) - var(--_cinder-banner-last-air))',
    );
  });

  // The dismiss control is a 24px target (UI-121) centred on the first line of text, not dropped
  // by the first-air offset that put its centre 3 to 6px under the text's.
  test('the dismiss button is at least 24px and centred on the first line of text', () => {
    const base = declarationsFor(css, '.cinder-banner__dismiss');
    expect(base.get('--_cinder-dismiss-size')).toBe('1.5rem');
    expect(base.get('min-inline-size')).toBe('var(--_cinder-dismiss-size)');
    expect(base.get('min-block-size')).toBe('var(--_cinder-dismiss-size)');
    const placed = declarationsFor(
      css,
      ".cinder-banner:not([data-cinder-variant='feature']) > .cinder-banner__dismiss",
    );
    expect(placed.get('align-self')).toBe('start');
    expect(placed.get('margin-block')).toContain('var(--_cinder-dismiss-size)');
    expect(placed.get('margin-block-start')).toBeUndefined();
  });

  // A Banner that ends in a text link ("Change retention") has leading under the link's letters,
  // like any line of text, and kept 15px under the descender against 11px over the capitals.
  describe('a row of links', () => {
    const trimsBottomFor = (needle: string): boolean => {
      let found = false;
      parse(css).walkRules((rule) => {
        const selector = rule.selector.replace(/\s+/g, '');
        if (!selector.includes(needle)) return;
        rule.walkDecls('padding-block-end', (declaration) => {
          found =
            declaration.value ===
            'calc(var(--_cinder-banner-inset) - var(--_cinder-banner-last-air))';
        });
      });
      return found;
    };

    test('takes the air under the last baseline off the bottom inset, as a bare banner does', () => {
      expect(trimsBottomFor('>.cinder-banner__actions.cinder-link')).toBe(true);
    });

    test('keeps the inset whole when the row holds a button face, a field or a select', () => {
      let excluded = '';
      parse(css).walkRules((rule) => {
        const selector = rule.selector.replace(/\s+/g, '');
        if (selector.includes('>.cinder-banner__actions.cinder-link')) excluded = selector;
      });
      for (const box of ['button', 'input', 'select', 'textarea', '.cinder-button']) {
        expect(excluded).toContain(box);
      }
      expect(excluded).toContain(':not(:has(>.cinder-banner__actions:is(');
    });

    test('no rule trims the bottom for an action row on its own', () => {
      // The bare rule says there is no action row, and the link rule needs a link in it.
      const trimmed: string[] = [];
      parse(css).walkRules((rule) => {
        rule.walkDecls('padding-block-end', () => {
          trimmed.push(rule.selector.replace(/\s+/g, ''));
        });
      });
      expect(
        trimmed.filter((selector) => selector.includes('actions') && !selector.includes('link')),
      ).toEqual([
        ".cinder-banner:not([data-cinder-variant='feature']):not(:has(>.cinder-banner__actions))",
      ]);
    });
  });

  test('a button label never wraps', () => {
    for (const control of ['button', 'a']) {
      expect(declarationsFor(css, `.cinder-banner__actions ${control}`).get('white-space')).toBe(
        'nowrap',
      );
    }
  });
});
