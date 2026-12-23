/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: ArticleCard } = await import('./article-card.svelte');
const { default: ArticleCardLocaleFixture } = await import('./article-card.fixture.svelte');

afterEach(() => cleanup());

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

describe('ArticleCard heading', () => {
  test('is an h3 holding the title by default', () => {
    const { container } = render(ArticleCard, { title: 'Shipping fast' });
    const heading = required(container, 'article h3');
    expect(heading.textContent?.trim()).toBe('Shipping fast');
    expect(container.querySelectorAll('h1, h2, h4, h5, h6')).toHaveLength(0);
  });

  test('renders h2 and h4 when asked', () => {
    const second = render(ArticleCard, { title: 'x', headingLevel: 2 });
    expect(second.container.querySelector('h2')).not.toBeNull();
    cleanup();
    const fourth = render(ArticleCard, { title: 'x', headingLevel: 4 });
    expect(fourth.container.querySelector('h4')).not.toBeNull();
  });

  test('falls back to h3 for an untyped level', () => {
    for (const level of [7, 1, '2']) {
      const props = JSON.parse(JSON.stringify({ title: 'x', headingLevel: level }));
      const { container } = render(ArticleCard, props);
      expect(container.querySelector('h3')).not.toBeNull();
      expect(container.querySelectorAll('h1, h2, h4, h5, h6, h7')).toHaveLength(0);
      cleanup();
    }
  });
});

describe('ArticleCard link', () => {
  test('with href the title is the one link and the one focusable element', () => {
    const { container } = render(ArticleCard, {
      title: 'Shipping fast',
      href: '/blog/shipping',
      category: 'Engineering',
      excerpt: 'Summary.',
      date: '2026-03-14',
      readingTime: '6 min read',
      author: { name: 'Priya Raman', avatarSrc: '/priya.jpg' },
      image: { src: '/cover.jpg', alt: 'A cover' },
    });
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('/blog/shipping');
    expect(links[0]?.textContent?.trim()).toBe('Shipping fast');
    expect(links[0]?.closest('h3')).not.toBeNull();
    expect(container.querySelectorAll(FOCUSABLE)).toHaveLength(1);
    expect(required(container, 'article').hasAttribute('data-cinder-interactive')).toBe(true);
  });

  test('is named by its title through aria-labelledby', () => {
    const { container } = render(ArticleCard, { title: 'Shipping fast', href: '#x' });
    const article = required(container, 'article');
    const labelledBy = article.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(container.querySelector(`[id="${labelledBy}"]`)).toBe(required(container, 'h3'));
  });

  test('without href nothing is interactive', () => {
    const { container } = render(ArticleCard, {
      title: 'Shipping fast',
      category: 'Engineering',
      author: { name: 'Priya Raman' },
    });
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelectorAll(FOCUSABLE)).toHaveLength(0);
    expect(required(container, 'article').hasAttribute('data-cinder-interactive')).toBe(false);
    expect(required(container, 'h3').textContent?.trim()).toBe('Shipping fast');
  });
});

describe('ArticleCard regions', () => {
  test('draws nothing for what it was not given', () => {
    const { container } = render(ArticleCard, { title: 'Only a title' });
    expect(container.querySelector('.cinder-article-card__media')).toBeNull();
    expect(container.querySelector('.cinder-badge')).toBeNull();
    expect(container.querySelector('.cinder-article-card__excerpt')).toBeNull();
    expect(container.querySelector('footer')).toBeNull();
    expect(required(container, 'article').hasAttribute('data-cinder-media')).toBe(false);
  });

  test('a reading time alone draws the footer without a time element', () => {
    const { container } = render(ArticleCard, { title: 'x', readingTime: '6 min read' });
    expect(required(container, 'footer').textContent).toContain('6 min read');
    expect(container.querySelector('time')).toBeNull();
  });

  test('the image forwards its source, alt and size and marks the card', () => {
    const { container } = render(ArticleCard, {
      title: 'x',
      image: { src: '/cover.jpg', alt: 'A cover', width: 640, height: 360 },
    });
    const image = required(container, '.cinder-article-card__media img');
    expect(image.getAttribute('src')).toBe('/cover.jpg');
    expect(image.getAttribute('alt')).toBe('A cover');
    expect(image.getAttribute('width')).toBe('640');
    expect(image.getAttribute('height')).toBe('360');
    expect(required(container, 'article').hasAttribute('data-cinder-media')).toBe(true);
  });

  test('the category is a badge with its text', () => {
    const { container } = render(ArticleCard, { title: 'x', category: 'Engineering' });
    expect(required(container, '.cinder-badge').textContent?.trim()).toBe('Engineering');
  });

  test('the excerpt is a paragraph', () => {
    const { container } = render(ArticleCard, { title: 'x', excerpt: 'A summary.' });
    expect(required(container, 'p.cinder-article-card__excerpt').textContent).toBe('A summary.');
  });

  test('the author prints the name and role once, with a decorative avatar and no link', () => {
    const { container } = render(ArticleCard, {
      title: 'x',
      author: { name: 'Priya Raman', role: 'Staff engineer', avatarSrc: '/priya.jpg' },
    });
    const footer = required(container, 'footer');
    expect(footer.textContent?.split('Priya Raman')).toHaveLength(2);
    expect(footer.textContent).toContain('Staff engineer');
    expect(required(footer, 'img').getAttribute('alt')).toBe('');
    expect(footer.querySelector('a')).toBeNull();
  });
});

describe('ArticleCard date', () => {
  test('writes the date in the locale with the original string as datetime', () => {
    const english = render(ArticleCard, { title: 'x', date: '2026-03-14', locale: 'en-US' });
    const time = required(english.container, 'time');
    expect(time.getAttribute('datetime')).toBe('2026-03-14');
    expect(time.textContent).toBe('Mar 14, 2026');
    cleanup();
    const german = render(ArticleCard, { title: 'x', date: '2026-03-14', locale: 'de-DE' });
    expect(required(german.container, 'time').textContent).toBe('14.03.2026');
  });

  test('a date-only string keeps its day, and a time zone prop moves it', () => {
    const utc = render(ArticleCard, { title: 'x', date: '2026-03-14' });
    expect(required(utc.container, 'time').textContent).toBe('Mar 14, 2026');
    cleanup();
    const zoned = render(ArticleCard, {
      title: 'x',
      date: '2026-03-14T02:00:00Z',
      timeZone: 'America/Los_Angeles',
    });
    expect(required(zoned.container, 'time').textContent).toBe('Mar 13, 2026');
  });

  test('uses the locale context when no locale prop is given', () => {
    const { container } = render(ArticleCardLocaleFixture, { locale: 'de-DE', date: '2026-03-14' });
    expect(required(container, 'time').textContent).toBe('14.03.2026');
  });

  test('an unparseable date draws no time element', () => {
    const { container } = render(ArticleCard, { title: 'x', date: 'not a date' });
    expect(container.querySelector('time')).toBeNull();
    expect(container.textContent).not.toContain('Invalid');
    expect(container.querySelector('footer')).toBeNull();
  });
});

describe('ArticleCard layout', () => {
  test('carries an attribute only for horizontal and featured', () => {
    const stacked = render(ArticleCard, { title: 'x' });
    expect(required(stacked.container, 'article').hasAttribute('data-cinder-layout')).toBe(false);
    cleanup();
    const horizontal = render(ArticleCard, { title: 'x', layout: 'horizontal' });
    expect(required(horizontal.container, 'article').getAttribute('data-cinder-layout')).toBe(
      'horizontal',
    );
    cleanup();
    const featured = render(ArticleCard, { title: 'x', layout: 'featured' });
    expect(required(featured.container, 'article').getAttribute('data-cinder-layout')).toBe(
      'featured',
    );
  });

  test('an unknown layout falls back to stacked', () => {
    const props = JSON.parse('{"title":"x","layout":"sideways"}');
    const { container } = render(ArticleCard, props);
    expect(required(container, 'article').hasAttribute('data-cinder-layout')).toBe(false);
  });
});

describe('ArticleCard rest props', () => {
  test('merges a custom class and forwards attributes to the article', () => {
    const { container } = render(ArticleCard, {
      title: 'x',
      class: 'my-custom-class',
      id: 'post-1',
      'data-testid': 'card',
    });
    const article = required(container, 'article');
    expect(article.classList.contains('cinder-article-card')).toBe(true);
    expect(article.classList.contains('my-custom-class')).toBe(true);
    expect(article.id).toBe('post-1');
    expect(article.getAttribute('data-testid')).toBe('card');
  });
});

describe('ArticleCard footer facts', () => {
  test('the date and reading time share one unit, so the dot between them cannot lead a line', async () => {
    const { container } = render(ArticleCard, {
      title: 'x',
      author: { name: 'Priya Raman' },
      date: '2026-03-14',
      readingTime: '4 min read',
    });
    const facts = required(container, '.cinder-article-card__facts');
    expect(facts.querySelectorAll('.cinder-article-card__item')).toHaveLength(2);
    expect(required(container, '.cinder-article-card__meta').children).toHaveLength(2);

    // Layout cannot run here: pin that the dot is drawn only between two items inside the unit.
    const css = await Bun.file(new URL('./article-card.css', import.meta.url)).text();
    expect(css).toContain('.cinder-article-card__item ~ .cinder-article-card__item::before');
    expect(css).not.toContain('.cinder-article-card__author, .cinder-article-card__item');
  });

  test('draws no unit when there is no date or reading time', () => {
    const { container } = render(ArticleCard, { title: 'x', author: { name: 'Priya Raman' } });
    expect(container.querySelector('.cinder-article-card__facts')).toBeNull();
  });
});

describe('ArticleCard stylesheet contract', () => {
  // Layout and paint cannot run here, so the rules that fix the round-two findings are pinned.
  test('one focus ring: the nested link clears its own box-shadow ring', async () => {
    const css = await Bun.file(new URL('./article-card.css', import.meta.url)).text();
    expect(css).toMatch(/__link:focus-visible \{[^}]*box-shadow: none;/);
  });

  // Loupe audit round three: a footer pinned to the bottom of a stretched card with no excerpt left
  // a hundred pixels of empty card, and the byline wrapped differently from card to card.
  test('only a card with an excerpt pins its footer to the block end; a narrow byline stacks', async () => {
    const css = await Bun.file(new URL('./article-card.css', import.meta.url)).text();
    const meta = /\n {2}\.cinder-article-card__meta \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(meta).not.toContain('margin-block-start: auto');
    expect(css).toMatch(/__excerpt ~ \.cinder-article-card__meta \{\s*margin-block-start: auto;/);
    expect(css).toMatch(
      /@container \(width < 32rem\) \{\s*\.cinder-article-card__meta:has\(> \.cinder-article-card__author\) \{\s*flex-direction: column;/,
    );
  });

  test('the card draws the page hairline, the media a dark scrim, the author avatar a visible fill', async () => {
    const css = await Bun.file(new URL('./article-card.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-article-card \{[^}]*border: var\(--cinder-border-width\) solid var\(--_cinder-page-edge\);/,
    );
    expect(css).toMatch(/__media::after \{[^}]*light-dark\(transparent,/);
    expect(css).toMatch(
      /__author :where\(\.cinder-avatar\) \{[^}]*background: var\(--cinder-fill-track\);/,
    );
  });
});

describe('ArticleCard plain layout', () => {
  test('carries the layout attribute and puts the date before the body, once', () => {
    const { container } = render(ArticleCard, {
      title: 'x',
      layout: 'plain',
      date: '2026-03-14',
      readingTime: '6 min read',
      author: { name: 'Priya Raman' },
    });
    expect(required(container, 'article').getAttribute('data-cinder-layout')).toBe('plain');
    const time = required(container, '.cinder-article-card__layout > time');
    expect(time.getAttribute('datetime')).toBe('2026-03-14');
    expect(time.textContent).toBe('Mar 14, 2026');
    expect(time.nextElementSibling?.className).toBe('cinder-article-card__body');
    expect(container.querySelectorAll('time')).toHaveLength(1);
    const footer = required(container, 'footer');
    expect(footer.querySelector('time')).toBeNull();
    expect(footer.textContent).toContain('6 min read');
    expect(footer.textContent).toContain('Priya Raman');
  });

  test('keeps the locale and time zone behavior of the date', () => {
    const { container } = render(ArticleCard, {
      title: 'x',
      layout: 'plain',
      date: '2026-03-14T02:00:00Z',
      locale: 'de-DE',
      timeZone: 'America/Los_Angeles',
    });
    expect(required(container, 'time').textContent).toBe('13.03.2026');
  });

  test('draws no image, keeps the category, and drops the footer without a reading time or author', () => {
    const { container } = render(ArticleCard, {
      title: 'x',
      layout: 'plain',
      category: 'Engineering',
      date: '2026-03-14',
      image: { src: '/cover.jpg', alt: 'A cover' },
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.cinder-article-card__media')).toBeNull();
    expect(required(container, 'article').hasAttribute('data-cinder-media')).toBe(false);
    expect(required(container, '.cinder-badge').textContent?.trim()).toBe('Engineering');
    expect(container.querySelector('footer')).toBeNull();
  });

  test('with no date draws no time element', () => {
    const { container } = render(ArticleCard, { title: 'x', layout: 'plain', date: 'nonsense' });
    expect(container.querySelector('time')).toBeNull();
  });

  test('with href the title is still the only link and focusable element', () => {
    const { container } = render(ArticleCard, {
      title: 'x',
      href: '/post',
      layout: 'plain',
      date: '2026-03-14',
    });
    expect(container.querySelectorAll(FOCUSABLE)).toHaveLength(1);
    expect(required(container, 'a').closest('h3')).not.toBeNull();
  });
});

describe('ArticleCard title settings', () => {
  /** The declarations of the first rule that starts with `selector`, on one line each. */
  async function declarations(selector: string): Promise<string> {
    const css = await Bun.file(new URL('./article-card.css', import.meta.url)).text();
    const start = css.indexOf(`\n  ${selector} {`);
    if (start === -1) throw new Error(`Expected a rule for ${selector}`);
    return css
      .slice(start, css.indexOf('}', start))
      .replaceAll(/\s+/g, ' ')
      .replaceAll('( ', '(')
      .replaceAll(' )', ')');
  }

  test('each title property is read with the value the title had before as its fallback', async () => {
    const title = await declarations('.cinder-article-card__title');
    for (const declaration of [
      'font-family: var(--cinder-article-card-title-font-family, inherit);',
      'font-size: var(--cinder-article-card-title-font-size, var(--cinder-text-xl));',
      'font-weight: var(--cinder-article-card-title-font-weight, var(--cinder-font-semibold));',
      'letter-spacing: var(--cinder-article-card-title-letter-spacing, revert-layer);',
      'line-height: var(--cinder-article-card-title-line-height, var(--cinder-leading-tight));',
    ]) {
      expect(title).toContain(declaration);
    }
    expect(title.match(/font-family:/g)).toHaveLength(1);
  });

  test('the featured title reads the same size property, with its own size as the fallback', async () => {
    expect(
      await declarations(
        ".cinder-article-card[data-cinder-layout='featured'] .cinder-article-card__title",
      ),
    ).toContain(
      'font-size: var(--cinder-article-card-title-font-size, clamp(var(--cinder-text-2xl), 4.5cqi, var(--cinder-text-4xl)));',
    );
  });
});

describe('ArticleCard title measure', () => {
  test('the title fills its line and its link keeps no inline ring room', async () => {
    const css = await Bun.file(new URL('./article-card.css', import.meta.url)).text();
    expect(css).toMatch(/__title \{[^}]*text-wrap: pretty;/);
    expect(css).toMatch(/__link \{[^}]*padding-inline: 0;[^}]*margin-inline: 0;/);
  });
});
