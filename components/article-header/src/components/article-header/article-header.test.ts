/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: ArticleHeader } = await import('./article-header.svelte');
const { default: ArticleHeaderLocaleFixture } = await import('./article-header.fixture.svelte');

afterEach(() => cleanup());

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

describe('ArticleHeader heading', () => {
  test('is the one h1 holding the title by default', () => {
    const { container } = render(ArticleHeader, { title: 'Shipping fast' });
    const headings = container.querySelectorAll('h1, h2, h3, h4, h5, h6');
    expect(headings).toHaveLength(1);
    expect(headings[0]?.tagName).toBe('H1');
    expect(headings[0]?.textContent).toBe('Shipping fast');
  });

  test('renders an h2 when asked', () => {
    const { container } = render(ArticleHeader, { title: 'x', headingLevel: 2 });
    expect(container.querySelector('h2')).not.toBeNull();
    expect(container.querySelector('h1')).toBeNull();
  });

  test('falls back to h1 for an untyped level', () => {
    for (const level of [5, '2', 0]) {
      const props = JSON.parse(JSON.stringify({ title: 'x', headingLevel: level }));
      const { container } = render(ArticleHeader, props);
      expect(container.querySelector('h1')).not.toBeNull();
      expect(container.querySelectorAll('h2, h3, h4, h5, h6')).toHaveLength(0);
      cleanup();
    }
  });

  test('is a header element', () => {
    const { container } = render(ArticleHeader, { title: 'x' });
    expect(required(container, 'header.cinder-article-header')).toBeTruthy();
  });
});

describe('ArticleHeader hgroup', () => {
  test('puts the eyebrow before the heading', () => {
    const { container } = render(ArticleHeader, { title: 'Title', eyebrow: 'Engineering' });
    const group = required(container, 'hgroup');
    expect(Array.from(group.children).map((child) => child.tagName)).toEqual(['P', 'H1']);
    expect(group.children[0]?.textContent).toBe('Engineering');
  });

  test('puts the description after the heading', () => {
    const { container } = render(ArticleHeader, { title: 'Title', description: 'A standfirst.' });
    const group = required(container, 'hgroup');
    expect(Array.from(group.children).map((child) => child.tagName)).toEqual(['H1', 'P']);
    expect(group.children[1]?.textContent).toBe('A standfirst.');
  });

  test('holds all three when all are given', () => {
    const { container } = render(ArticleHeader, {
      title: 'Title',
      eyebrow: 'Engineering',
      description: 'A standfirst.',
    });
    expect(Array.from(required(container, 'hgroup').children).map((c) => c.tagName)).toEqual([
      'P',
      'H1',
      'P',
    ]);
  });

  test('without either, the heading stands alone with no hgroup', () => {
    const { container } = render(ArticleHeader, { title: 'Title' });
    expect(container.querySelector('hgroup')).toBeNull();
    expect(required(container, 'h1').parentElement?.classList).toContain(
      'cinder-article-header__inner',
    );
  });
});

describe('ArticleHeader regions', () => {
  test('a bare title draws no meta, tags, figure or hgroup', () => {
    const { container } = render(ArticleHeader, { title: 'Only a title' });
    expect(container.querySelector('.cinder-article-header__meta')).toBeNull();
    expect(container.querySelector('ul')).toBeNull();
    expect(container.querySelector('figure')).toBeNull();
    expect(container.querySelector('hgroup')).toBeNull();
  });

  test('an empty tags array draws no list', () => {
    const { container } = render(ArticleHeader, { title: 'x', tags: [] });
    expect(container.querySelector('ul')).toBeNull();
  });
});

describe('ArticleHeader align', () => {
  test('marks only start alignment', () => {
    const start = render(ArticleHeader, { title: 'x', align: 'start' });
    expect(required(start.container, 'header').getAttribute('data-cinder-align')).toBe('start');
    cleanup();
    const center = render(ArticleHeader, { title: 'x', align: 'center' });
    expect(required(center.container, 'header').hasAttribute('data-cinder-align')).toBe(false);
    cleanup();
    const unknown = render(ArticleHeader, JSON.parse('{"title":"x","align":"end"}'));
    expect(required(unknown.container, 'header').hasAttribute('data-cinder-align')).toBe(false);
  });
});

describe('ArticleHeader meta', () => {
  test('prints the author name and role once, with a decorative avatar and no link', () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      author: { name: 'Priya Raman', role: 'Staff engineer', avatarSrc: '/priya.jpg' },
    });
    const meta = required(container, '.cinder-article-header__meta');
    expect(meta.textContent?.split('Priya Raman')).toHaveLength(2);
    expect(meta.textContent?.split('Staff engineer')).toHaveLength(2);
    expect(required(meta, 'img').getAttribute('alt')).toBe('');
    expect(meta.querySelector('a')).toBeNull();
  });

  test('writes the date in the locale with the original string as datetime', () => {
    const english = render(ArticleHeader, { title: 'x', date: '2026-03-14', locale: 'en-US' });
    const time = required(english.container, 'time');
    expect(time.getAttribute('datetime')).toBe('2026-03-14');
    expect(time.textContent).toBe('Mar 14, 2026');
    cleanup();
    const german = render(ArticleHeader, { title: 'x', date: '2026-03-14', locale: 'de-DE' });
    expect(required(german.container, 'time').textContent).toBe('14.03.2026');
  });

  test('a date-only string keeps its day', () => {
    const { container } = render(ArticleHeader, { title: 'x', date: '2026-03-14' });
    expect(required(container, 'time').textContent).toBe('Mar 14, 2026');
  });

  test('uses the locale context when no locale prop is given', () => {
    const { container } = render(ArticleHeaderLocaleFixture, {
      locale: 'de-DE',
      date: '2026-03-14',
    });
    expect(required(container, 'time').textContent).toBe('14.03.2026');
  });

  test('an unparseable date draws no time element', () => {
    const { container } = render(ArticleHeader, { title: 'x', date: 'not a date' });
    expect(container.querySelector('time')).toBeNull();
    expect(container.textContent).not.toContain('Invalid');
    expect(container.querySelector('.cinder-article-header__meta')).toBeNull();
  });

  test('the reading time is plain text', () => {
    const { container } = render(ArticleHeader, { title: 'x', readingTime: '8 min read' });
    const meta = required(container, '.cinder-article-header__meta');
    expect(meta.textContent).toContain('8 min read');
    expect(meta.querySelector('time, a')).toBeNull();
  });
});

describe('ArticleHeader tags', () => {
  test('is a list labelled Tags with one item per tag in order', () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      tags: [
        { id: 'a', label: 'Alpha', href: '/alpha' },
        { id: 'b', label: 'Beta' },
      ],
    });
    const list = required(container, 'ul');
    expect(list.getAttribute('aria-label')).toBe('Tags');
    expect(Array.from(list.querySelectorAll('li')).map((item) => item.textContent?.trim())).toEqual(
      ['Alpha', 'Beta'],
    );
  });

  test('a tag with an href is a link named by its label; one without is not', () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      tags: [
        { id: 'a', label: 'Alpha', href: '/alpha' },
        { id: 'b', label: 'Beta' },
      ],
    });
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('/alpha');
    expect(links[0]?.textContent?.trim()).toBe('Alpha');
  });

  test('two tags with the same label and different ids both render', () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      tags: [
        { id: 'one', label: 'Same' },
        { id: 'two', label: 'Same' },
      ],
    });
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });
});

describe('ArticleHeader image', () => {
  test('is a figure with the picture, loaded eagerly', () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      image: { src: '/cover.jpg', alt: 'A cover' },
    });
    const figure = required(container, 'figure');
    const image = required(figure, 'img');
    expect(image.getAttribute('src')).toBe('/cover.jpg');
    expect(image.getAttribute('alt')).toBe('A cover');
    expect(image.getAttribute('loading')).toBe('eager');
    expect(figure.querySelector('figcaption')).toBeNull();
  });

  test('the picture forwards its sources, srcset and sizes', () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      image: {
        src: '/cover.jpg',
        alt: 'A cover',
        sources: [{ srcset: '/cover.avif', type: 'image/avif' }],
        srcset: '/cover.jpg 1x, /cover@2x.jpg 2x',
        sizes: '50vw',
      },
    });
    expect(required(container, 'figure picture source').getAttribute('srcset')).toBe('/cover.avif');
    const image = required(container, 'figure picture img');
    expect(image.getAttribute('srcset')).toBe('/cover.jpg 1x, /cover@2x.jpg 2x');
    expect(image.getAttribute('sizes')).toBe('50vw');
  });

  test('draws a figcaption inside the figure only when given a caption', () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      image: { src: '/cover.jpg', alt: 'A cover', caption: 'Drawn to scale.' },
    });
    expect(required(required(container, 'figure'), 'figcaption').textContent).toBe(
      'Drawn to scale.',
    );
  });
});

describe('ArticleHeader rest props', () => {
  test('merges a custom class and forwards attributes to the header', () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      class: 'my-custom-class',
      id: 'top',
      'data-testid': 'header',
    });
    const header = required(container, 'header');
    expect(header.classList.contains('cinder-article-header')).toBe(true);
    expect(header.classList.contains('my-custom-class')).toBe(true);
    expect(header.id).toBe('top');
    expect(header.getAttribute('data-testid')).toBe('header');
  });
});

describe('ArticleHeader facts and gutter', () => {
  test('the date and reading time share one unit, so the dot between them cannot lead a line', async () => {
    const { container } = render(ArticleHeader, {
      title: 'x',
      author: { name: 'Priya Raman' },
      date: '2026-03-14',
      readingTime: '8 min read',
    });
    const facts = required(container, '.cinder-article-header__facts');
    expect(facts.querySelectorAll('.cinder-article-header__item')).toHaveLength(2);
    expect(required(container, '.cinder-article-header__meta').children).toHaveLength(2);

    const css = await Bun.file(new URL('./article-header.css', import.meta.url)).text();
    expect(css).toContain('.cinder-article-header__item ~ .cinder-article-header__item::before');
    expect(css).not.toContain('.cinder-article-header__author, .cinder-article-header__item');
  });

  // Loupe audit round three: a cover at the full width of a wide Container was taller than the
  // screen, and a centred standfirst wrapped to three ragged lines in a phone column.
  test('the cover is capped in both directions and a narrow header start-aligns, after the centred rules', async () => {
    const css = await Bun.file(new URL('./article-header.css', import.meta.url)).text();
    expect(css).toMatch(/__figure \{\s*max-inline-size: 60rem;/);
    expect(css).toMatch(/__figure :where\(\.cinder-image\) \{[^}]*max-block-size: 32rem;/);
    const narrow = css.indexOf('@container (width < 30rem)');
    expect(narrow).toBeGreaterThan(css.indexOf('.cinder-article-header__tags {'));
    expect(css.slice(narrow)).toContain('text-align: start;');
  });

  test('the header adds no inline gutter of its own, so it lines up with the body beneath it', async () => {
    const css = await Bun.file(new URL('./article-header.css', import.meta.url)).text();
    const start = css.indexOf('.cinder-article-header__inner {');
    const block = css.slice(start, css.indexOf('}', start));
    expect(block).toContain('padding-inline: 0');
  });
});

describe('ArticleHeader title wrapping', () => {
  // Layout cannot run here, so the stylesheet contract is pinned: only a centred title balances.
  test('a start-aligned title wraps with pretty, and only the centred one balances', async () => {
    const css = await Bun.file(new URL('./article-header.css', import.meta.url)).text();
    expect(css).toMatch(/__title \{[^}]*text-wrap: pretty;/);
    expect(css).toMatch(
      /\.cinder-article-header:not\(\[data-cinder-align='start'\]\) \.cinder-article-header__title \{\s*text-wrap: balance;/,
    );
  });
});

describe('ArticleHeader font family', () => {
  test('no font-family uses the heading weight token', async () => {
    const css = await Bun.file(new URL('./article-header.css', import.meta.url)).text();
    expect(css).not.toMatch(/font-family:[^;]*--cinder-font-heading/);
  });
});
