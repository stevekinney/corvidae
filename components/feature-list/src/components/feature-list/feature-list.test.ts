/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: FeatureList } = await import('./feature-list.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
const { createRawSnippet } = await import('svelte');

afterEach(() => cleanup());

const icon = createRawSnippet(() => ({ render: () => '<svg data-icon=""></svg>' }));

const ITEMS = [
  { id: 'deploy', title: 'Push to deploy', description: 'Every merge ships.' },
  { id: 'preview', title: 'Preview branches', description: 'Each branch gets a URL.' },
  { id: 'rollback', title: 'Instant rollback', description: 'One click to undo.' },
];

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

describe('FeatureList', () => {
  test('is a list with a level-three title and a description per item', () => {
    const { container } = render(FeatureList, { items: ITEMS });
    const rows = container.querySelectorAll('ul > li');
    expect(rows).toHaveLength(3);
    for (const [index, row] of [...rows].entries()) {
      expect(row.querySelector('h3')?.textContent?.trim()).toBe(ITEMS[index]?.title);
      expect(row.textContent).toContain(ITEMS[index]!.description);
    }
  });

  test('honours headingLevel and falls back to level three for an untyped value', () => {
    const { container } = render(FeatureList, { items: ITEMS, headingLevel: 2 });
    expect(container.querySelectorAll('h2')).toHaveLength(3);
    cleanup();
    const untyped = render(FeatureList, { items: ITEMS, headingLevel: 1 as never });
    expect(untyped.container.querySelectorAll('h3')).toHaveLength(3);
    expect(untyped.container.querySelector('h1')).toBeNull();
  });

  test('draws an icon only for an item that has one, decorative, before or inside the title', () => {
    const items = [{ ...ITEMS[0]!, icon }, ITEMS[1]!];
    const tile = render(FeatureList, { items });
    expect(tile.container.querySelectorAll('.cinder-feature-list__icon')).toHaveLength(1);
    const tileIcon = required(tile.container, '.cinder-feature-list__icon');
    expect(tileIcon.getAttribute('aria-hidden')).toBe('true');
    expect(tileIcon.closest('h3')).toBeNull();
    cleanup();
    const inline = render(FeatureList, { items, iconStyle: 'inline' });
    expect(required(inline.container, 'h3 .cinder-feature-list__icon')).not.toBeNull();
    expect(
      inline.container
        .querySelector('.cinder-feature-list')
        ?.getAttribute('data-cinder-icon-style'),
    ).toBe('inline');
  });

  test('draws the tile as a FeaturedIcon and the inline icon as a bare glyph', () => {
    const items = [{ ...ITEMS[0]!, icon }];
    const tile = render(FeatureList, { items });
    const tileIcon = required(tile.container, '.cinder-feature-list__icon');
    expect(tileIcon.classList.contains('cinder-featured-icon')).toBe(true);
    expect(tileIcon.getAttribute('data-cinder-tone')).toBe('accent');
    expect(tileIcon.getAttribute('data-cinder-size')).toBe('md');
    cleanup();
    const inline = render(FeatureList, { items, iconStyle: 'inline' });
    const inlineIcon = required(inline.container, '.cinder-feature-list__icon');
    expect(inlineIcon.classList.contains('cinder-featured-icon')).toBe(false);
  });

  test('links to href with the label and the title in the accessible name', () => {
    const items = [{ ...ITEMS[0]!, href: '/deploy', linkLabel: 'See how' }, ITEMS[1]!];
    const { container } = render(FeatureList, { items });
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('/deploy');
    expect(links[0]?.textContent?.replace(/\s+/g, ' ').trim()).toBe('See how about Push to deploy');
  });

  test('defaults the link label to "Learn more"', () => {
    const { container } = render(FeatureList, { items: [{ ...ITEMS[0]!, href: '/deploy' }] });
    expect(required(container, 'a').textContent).toContain('Learn more');
  });

  test('sets columns for a grid and the list attribute for a list, never both', () => {
    const grid = render(FeatureList, { items: ITEMS });
    const gridRoot = required(grid.container, '.cinder-feature-list');
    expect(gridRoot.getAttribute('data-cinder-columns')).toBe('3');
    expect(gridRoot.hasAttribute('data-cinder-presentation')).toBe(false);
    cleanup();
    const four = render(FeatureList, { items: ITEMS, columns: 4 });
    expect(
      required(four.container, '.cinder-feature-list').getAttribute('data-cinder-columns'),
    ).toBe('4');
    cleanup();
    const list = render(FeatureList, { items: ITEMS, presentation: 'list', columns: 2 });
    const listRoot = required(list.container, '.cinder-feature-list');
    expect(listRoot.getAttribute('data-cinder-presentation')).toBe('list');
    expect(listRoot.hasAttribute('data-cinder-columns')).toBe(false);
  });

  test('keeps the first of two items that share an id instead of throwing', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(FeatureList, {
        items: [...ITEMS, { id: 'deploy', title: 'Repeated', description: 'Dropped.' }],
      });
      expect(container.querySelectorAll('li')).toHaveLength(3);
      expect(container.textContent).not.toContain('Repeated');
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Duplicate item ids'));
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('renders nothing for an untyped non-array of items', () => {
    const { container } = render(FeatureList, { items: undefined as never });
    expect(container.querySelectorAll('li')).toHaveLength(0);
  });

  test('forwards rest attributes and a custom class to the root', () => {
    const { container } = render(FeatureList, {
      items: ITEMS,
      class: 'mine',
      'data-testid': 'features',
    });
    const root = required(container, '[data-testid="features"]');
    expect(root.classList.contains('cinder-feature-list')).toBe(true);
    expect(root.classList.contains('mine')).toBe(true);
  });
});

describe('FeatureList linked titles and links', () => {
  const LINKS = [
    { label: 'GitHub', href: '/github' },
    { label: 'npm', href: '/npm' },
  ];

  test('titleHref makes the heading text one link named by the title, the icon outside it', () => {
    const items = [{ ...ITEMS[0]!, icon, titleHref: '/deploy' }];
    const { container } = render(FeatureList, { items, iconStyle: 'inline', headingLevel: 2 });
    const heading = required(container, 'h2');
    const links = heading.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('/deploy');
    expect(links[0]?.textContent?.trim()).toBe('Push to deploy');
    expect(links[0]?.getAttribute('data-color')).toBe('inherit');
    expect(links[0]?.getAttribute('data-underline')).toBe('hover');
    expect(links[0]?.querySelector('.cinder-feature-list__icon')).toBeNull();
    expect(heading.querySelector('.cinder-feature-list__icon')).not.toBeNull();
  });

  test('draws one list item and link per entry, in order, named by label and title', () => {
    const { container } = render(FeatureList, { items: [{ ...ITEMS[0]!, links: LINKS }] });
    const rows = container.querySelectorAll('.cinder-feature-list__links > li');
    expect(rows).toHaveLength(2);
    expect([...rows].map((row) => row.querySelector('a')?.getAttribute('href'))).toEqual([
      '/github',
      '/npm',
    ]);
    expect(rows[0]?.textContent?.replace(/\s+/g, ' ').trim()).toBe('GitHub about Push to deploy');
    const list = required(container, '.cinder-feature-list__links');
    expect(list.previousElementSibling?.className).toBe('cinder-feature-list__description');
  });

  test('an empty links array draws nothing', () => {
    const { container } = render(FeatureList, { items: [{ ...ITEMS[0]!, links: [] }] });
    expect(container.querySelector('.cinder-feature-list__links')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
  });

  test('a non-empty links list wins over href and linkLabel; an empty one does not', () => {
    const both = render(FeatureList, {
      items: [{ ...ITEMS[0]!, titleHref: '/t', href: '/more', linkLabel: 'See how', links: LINKS }],
    });
    expect([...both.container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/t',
      '/github',
      '/npm',
    ]);
    cleanup();
    const empty = render(FeatureList, {
      items: [{ ...ITEMS[0]!, titleHref: '/t', href: '/more', links: [] }],
    });
    expect([...empty.container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/t',
      '/more',
    ]);
  });

  test('two entries with the same label and URL both render', () => {
    const { container } = render(FeatureList, {
      items: [{ ...ITEMS[0]!, links: [LINKS[0]!, LINKS[0]!] }],
    });
    expect(container.querySelectorAll('.cinder-feature-list__links a')).toHaveLength(2);
  });

  test('works in the list presentation', () => {
    const { container } = render(FeatureList, {
      items: [{ ...ITEMS[0]!, titleHref: '/t', links: LINKS }],
      presentation: 'list',
    });
    expect(required(container, 'h3 a').textContent?.trim()).toBe('Push to deploy');
    expect(container.querySelectorAll('.cinder-feature-list__links a')).toHaveLength(2);
  });
});

describe('FeatureList title settings', () => {
  /** The declarations of the first rule that starts with `selector`, on one line each. */
  async function declarations(selector: string): Promise<string> {
    const css = await Bun.file(new URL('./feature-list.css', import.meta.url)).text();
    const start = css.indexOf(`\n  ${selector} {`);
    if (start === -1) throw new Error(`Expected a rule for ${selector}`);
    return css
      .slice(start, css.indexOf('}', start))
      .replaceAll(/\s+/g, ' ')
      .replaceAll('( ', '(')
      .replaceAll(' )', ')');
  }

  test('each title property is read with the value the title had before as its fallback', async () => {
    const title = await declarations('.cinder-feature-list__title');
    for (const declaration of [
      'font-family: var(--cinder-feature-list-title-font-family, inherit);',
      'font-size: var(--cinder-feature-list-title-font-size, var(--cinder-text-lg));',
      'font-weight: var(--cinder-feature-list-title-font-weight, var(--cinder-font-semibold));',
      'letter-spacing: var(--cinder-feature-list-title-letter-spacing, revert-layer);',
      'line-height: var(--cinder-feature-list-title-line-height, var(--cinder-leading-snug));',
    ]) {
      expect(title).toContain(declaration);
    }
  });

  test('the run-in title keeps its own size and line height, whatever is set', async () => {
    const title = await declarations(
      ".cinder-feature-list[data-cinder-presentation='list'] .cinder-feature-list__title",
    );
    expect(title).toContain('font-size: var(--cinder-text-base);');
    expect(title).toContain('line-height: var(--cinder-leading-snug);');
  });
});

describe('FeatureList run-in list alignment', () => {
  test('the text of a tiled row drops by half the tile-versus-line difference', async () => {
    const css = await Bun.file(new URL('./feature-list.css', import.meta.url)).text();
    const rule = css.slice(css.indexOf('.cinder-feature-list__text {\n    padding-block-start'));
    expect(rule.slice(0, rule.indexOf('}'))).toContain('calc((var(--cinder-space-10) - 1lh) / 2)');
    expect(css).toContain(":not([data-cinder-icon-style='inline'])");
  });

  test('the offset floor is a length: max() of a bare 0 and a length is invalid, so the padding was dropped', async () => {
    const css = await Bun.file(new URL('./feature-list.css', import.meta.url)).text();
    const rule = css.slice(css.indexOf('.cinder-feature-list__text {\n    padding-block-start'));
    const declaration = rule.slice(0, rule.indexOf('}'));
    expect(declaration).toContain('padding-block-start: max(0rem,');
    expect(declaration).not.toContain('max(var(--cinder-space-0)');
  });

  test('the run-in text owns its type size and line height, so 1lh is the first line', async () => {
    const css = await Bun.file(new URL('./feature-list.css', import.meta.url)).text();
    const rule = css.slice(
      css.indexOf("[data-cinder-presentation='list'] .cinder-feature-list__text {"),
    );
    const declaration = rule.slice(0, rule.indexOf('}'));
    expect(declaration).toContain('font-size: var(--cinder-text-base)');
    expect(declaration).toContain('line-height: var(--cinder-leading-relaxed)');
  });

  test('a link keeps room for its focus ring without moving layout', async () => {
    const css = await Bun.file(new URL('./feature-list.css', import.meta.url)).text();
    const rule = css.slice(css.indexOf('.cinder-feature-list__link .cinder-link {'));
    const declaration = rule.slice(0, rule.indexOf('}'));
    expect(declaration).toContain('padding:');
    expect(declaration).toContain('margin: calc(-1 *');
  });
});
