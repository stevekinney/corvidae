/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import {
  atRuleDeclarationsFor,
  declarationsFor,
} from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Link } = await import('./link.svelte');
const { createRawSnippet } = await import('svelte');

/** Creates a Svelte 5 Snippet that renders text content. */
function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
  }));
}

describe('Link rendering', () => {
  test('renders an <a> element by default', () => {
    const { container } = render(Link, {
      props: { href: '/about', children: textSnippet('About') },
    });
    const anchor = container.querySelector('a');
    expect(anchor).not.toBeNull();
    expect(anchor?.textContent?.trim()).toContain('About');
  });

  test('applies cinder-link class to the root element', () => {
    const { container } = render(Link, {
      props: { href: '/about', children: textSnippet('About') },
    });
    expect(container.querySelector('.cinder-link')).not.toBeNull();
  });

  test('class prop merges with cinder-link', () => {
    const { container } = render(Link, {
      props: { href: '/about', class: 'extra-class', children: textSnippet('About') },
    });
    const anchor = container.querySelector('a');
    expect(anchor?.classList.contains('cinder-link')).toBe(true);
    expect(anchor?.classList.contains('extra-class')).toBe(true);
  });

  test('href is set on the rendered <a>', () => {
    const { container } = render(Link, {
      props: { href: '/products', children: textSnippet('Products') },
    });
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/products');
  });

  test('data-cinder-link attribute is present', () => {
    const { container } = render(Link, {
      props: { href: '/about', children: textSnippet('About') },
    });
    expect(container.querySelector('[data-cinder-link]')).not.toBeNull();
  });
});

describe('Link underline prop', () => {
  test('defaults to data-underline="always": colour alone never marks a link', () => {
    const { container } = render(Link, {
      props: { href: '/about', children: textSnippet('About') },
    });
    expect(container.querySelector('[data-underline="always"]')).not.toBeNull();
  });

  test('the more variant keeps underline-on-hover by default, its chevron being the cue', () => {
    const { container } = render(Link, {
      props: { href: '/about', variant: 'more', children: textSnippet('Open') },
    });
    expect(container.querySelector('[data-underline="hover"]')).not.toBeNull();
  });

  test('data-underline="always" is set when underline="always"', () => {
    const { container } = render(Link, {
      props: { href: '/about', underline: 'always', children: textSnippet('About') },
    });
    expect(container.querySelector('[data-underline="always"]')).not.toBeNull();
  });

  test('data-underline="none" is set when underline="none"', () => {
    const { container } = render(Link, {
      props: { href: '/about', underline: 'none', children: textSnippet('About') },
    });
    expect(container.querySelector('[data-underline="none"]')).not.toBeNull();
  });
});

describe('Link variant prop (COR-2329)', () => {
  // The first cut of the more form put the chevron in a shared snippet, and the whitespace before
  // it rendered into every inline link: "LoDo" read "LoDo ", which broke every caller that reads a
  // link's text or sets links in a line. An inline link renders its children and nothing else.
  test('an inline link renders its children alone: no trailing whitespace, chevron or extra node', () => {
    for (const disabled of [false, true]) {
      const { container, unmount } = render(Link, {
        props: { href: '/places/lodo', disabled, children: textSnippet('LoDo') },
      });
      const root = container.querySelector('.cinder-link');
      expect(root?.textContent).toBe('LoDo');
      expect([...(root?.children ?? [])].map((child) => child.outerHTML)).toEqual([
        '<span>LoDo</span>',
      ]);
      const textNodes = [...(root?.childNodes ?? [])].filter(
        (node) => node.nodeType === Node.TEXT_NODE,
      );
      expect(textNodes).toEqual([]);
      unmount();
    }
    // Byte for byte what the link rendered before the more form existed.
    const { container } = render(Link, {
      props: { href: '/a', children: textSnippet('LoDo') },
    });
    expect(container.querySelector('a')?.outerHTML).toBe(
      '<a href="/a" class="cinder-link" data-cinder-link="true" data-underline="always" data-color="primary"><span>LoDo</span><!----></a>',
    );
  });

  test('a more link reads as its words alone, the chevron straight after them', () => {
    for (const disabled of [false, true]) {
      const { container, unmount } = render(Link, {
        props: { href: '/reviews', variant: 'more', disabled, children: textSnippet('Open') },
      });
      const root = container.querySelector('.cinder-link');
      expect(root?.textContent).toBe('Open');
      expect([...(root?.children ?? [])].map((child) => child.tagName.toLowerCase())).toEqual([
        'span',
        'svg',
      ]);
      unmount();
    }
  });

  test('an inline link has no variant attribute and no chevron', () => {
    const { container } = render(Link, {
      props: { href: '/reviews', children: textSnippet('Open Reviews') },
    });
    const anchor = container.querySelector('a');
    expect(anchor?.hasAttribute('data-variant')).toBe(false);
    expect(anchor?.querySelector('.cinder-link__chevron')).toBeNull();
  });

  test('the more form marks itself and ends in a hidden chevron after the words', () => {
    const { container } = render(Link, {
      props: { href: '/reviews', variant: 'more', children: textSnippet('Open Reviews') },
    });
    const anchor = container.querySelector('a');
    expect(anchor?.getAttribute('data-variant')).toBe('more');
    const chevron = anchor?.querySelector('svg.cinder-link__chevron');
    expect(chevron?.getAttribute('aria-hidden')).toBe('true');
    // The chevron comes after the words, and the accessible name is the words alone.
    expect(anchor?.lastElementChild).toBe(chevron ?? null);
    expect(anchor?.textContent?.trim()).toBe('Open Reviews');
  });

  test('a disabled more link keeps its form', () => {
    const { container } = render(Link, {
      props: { variant: 'more', disabled: true, children: textSnippet('Open Reviews') },
    });
    const span = container.querySelector('span[aria-disabled="true"]');
    expect(span?.getAttribute('data-variant')).toBe('more');
    expect(span?.querySelector('.cinder-link__chevron')).not.toBeNull();
  });

  test('an unknown variant renders as an inline link', () => {
    // A value outside the type, as an untyped caller could pass.
    const props = { href: '/reviews', variant: 'loud', children: textSnippet('Open Reviews') };
    const { container } = render(Link, { props } as never);
    expect(container.querySelector('a')?.hasAttribute('data-variant')).toBe(false);
  });

  test('the more form reaches a 24px hit area under a mouse and 44px under a coarse pointer, above what follows', async () => {
    const source = await Bun.file(new URL('./link.css', import.meta.url)).text();
    const css = source.replace(/\s+/g, ' ');
    const coarseAt = css.indexOf('@media (any-pointer: coarse)');
    const fine = css.slice(0, coarseAt);
    const coarse = css.slice(coarseAt);
    // The pseudo-element is drawn at every pointer, sized from the hit variable.
    expect(fine).toMatch(
      /\.cinder-link\[data-variant='more'\]::before \{[^}]*block-size: max\(100%, var\(--_cinder-link-hit\)\);[^}]*inset-block-start: calc\(50% - max\(100%, var\(--_cinder-link-hit\)\) \/ 2\)/,
    );
    expect(fine).toMatch(/--_cinder-link-hit: 1\.5rem;/);
    expect(fine).toMatch(/\.cinder-link\[data-variant='more'\] \{[^}]*z-index: 1;/);
    expect(coarse).toMatch(/--_cinder-link-hit: var\(--cinder-touch-target-min\);/);
  });
});

describe('Link touchTarget prop', () => {
  test('opts an inline link into a larger target only when true', () => {
    for (const disabled of [false, true]) {
      for (const [props, expected] of [
        [{ touchTarget: true }, true],
        [{ touchTarget: false }, false],
        [{}, false],
        [{ variant: 'more', touchTarget: true }, false],
      ] as const) {
        const { container, unmount } = render(Link, {
          props: { href: '/reviews', children: textSnippet('Open Reviews'), disabled, ...props },
        });
        expect(
          container.querySelector('.cinder-link')?.hasAttribute('data-cinder-touch-target'),
        ).toBe(expected);
        unmount();
      }
    }
  });

  test('extends only opted-in links and uses the coarse-pointer target token', async () => {
    const css = await Bun.file(new URL('./link.css', import.meta.url)).text();
    const selector = '.cinder-link[data-cinder-touch-target]';
    const rule = declarationsFor(css, selector);
    const pseudo = declarationsFor(css, `${selector}::before`);
    expect(rule.get('position')).toBe('relative');
    expect(rule.has('z-index')).toBe(false);
    expect(rule.get('--_cinder-link-hit')).toBe('1.5rem');
    expect(pseudo.get('content')).toBe("''");
    expect(pseudo.get('position')).toBe('absolute');
    expect(pseudo.get('block-size')).toBe('max(100%, var(--_cinder-link-hit))');
    expect(pseudo.get('inset-block-start')).toBe(
      'calc(50% - max(100%, var(--_cinder-link-hit)) / 2)',
    );
    expect(pseudo.get('inset-inline')).toBe('min(0px, calc((100% - var(--_cinder-link-hit)) / 2))');
    expect(declarationsFor(css, '.cinder-link::before').size).toBe(0);
    expect(
      atRuleDeclarationsFor(
        css,
        'media',
        '(any-pointer: coarse)',
        `${selector}, .cinder-link[data-variant='more']`,
      ).get('--_cinder-link-hit'),
    ).toBe('var(--cinder-touch-target-min)');
  });
});

test('only the more form places inline content inside a single label before its chevron', () => {
  const children = createRawSnippet(() => ({
    render: () => '<span>Event <code>12</code> failed</span>',
  }));
  for (const disabled of [false, true]) {
    for (const variant of ['inline', 'more'] as const) {
      const { container, unmount } = render(Link, {
        props: { href: '/events', children, variant, disabled },
      });
      const root = container.querySelector('.cinder-link');
      const label = root?.querySelector('span.cinder-link__label');
      if (variant === 'more') {
        expect(root?.firstElementChild).toBe(label);
        expect(label?.nextElementSibling?.matches('svg.cinder-link__chevron')).toBe(true);
        expect(label?.querySelector('code')?.textContent).toBe('12');
        expect(label?.textContent).toBe('Event 12 failed');
        expect(root?.textContent).toBe(label?.textContent);
      } else {
        expect(label).toBeNull();
      }
      unmount();
    }
  }
});

describe('Link color prop', () => {
  test('defaults to data-color="primary"', () => {
    const { container } = render(Link, {
      props: { href: '/about', children: textSnippet('About') },
    });
    expect(container.querySelector('[data-color="primary"]')).not.toBeNull();
  });

  test('data-color="inherit" is set when color="inherit"', () => {
    const { container } = render(Link, {
      props: { href: '/about', color: 'inherit', children: textSnippet('About') },
    });
    expect(container.querySelector('[data-color="inherit"]')).not.toBeNull();
  });
});

describe('Link external prop', () => {
  test('says in its accessible name that it opens a new tab, only when it does', () => {
    const nameOf = (props: Record<string, unknown>): string =>
      render(Link, {
        props: { href: 'https://example.com', children: textSnippet('Guide'), ...props },
      })
        .container.querySelector('a')
        ?.textContent?.trim() ?? '';
    expect(nameOf({ external: true })).toBe('Guide (opens in a new tab)');
    expect(nameOf({ external: true, variant: 'more' })).toBe('Guide (opens in a new tab)');
    expect(nameOf({ external: true, newTabLabel: '(nouvel onglet)' })).toBe(
      'Guide (nouvel onglet)',
    );
    expect(nameOf({ external: true, target: '_self' })).toBe('Guide');
    expect(nameOf({})).toBe('Guide');
  });

  test('adds target="_blank" when external=true and no target supplied', () => {
    const { container } = render(Link, {
      props: { href: 'https://example.com', external: true, children: textSnippet('External') },
    });
    expect(container.querySelector('a')?.getAttribute('target')).toBe('_blank');
  });

  test('adds rel="noopener noreferrer" when external=true and no rel supplied', () => {
    const { container } = render(Link, {
      props: { href: 'https://example.com', external: true, children: textSnippet('External') },
    });
    const rel = container.querySelector('a')?.getAttribute('rel') ?? '';
    expect(rel).toContain('noopener');
    expect(rel).toContain('noreferrer');
  });

  test('merges external rel values with consumer-supplied rel', () => {
    const { container } = render(Link, {
      props: {
        href: 'https://example.com',
        external: true,
        rel: 'sponsored',
        children: textSnippet('External'),
      },
    });
    const rel = container.querySelector('a')?.getAttribute('rel') ?? '';
    expect(rel).toContain('sponsored');
    expect(rel).toContain('noopener');
    expect(rel).toContain('noreferrer');
  });

  test('does not duplicate rel parts already present in consumer rel', () => {
    const { container } = render(Link, {
      props: {
        href: 'https://example.com',
        external: true,
        rel: 'noopener noreferrer',
        children: textSnippet('External'),
      },
    });
    const rel = container.querySelector('a')?.getAttribute('rel') ?? '';
    // "noopener" should appear only once
    expect(rel.split('noopener').length - 1).toBe(1);
  });

  test('preserves consumer-supplied target when external=true', () => {
    const { container } = render(Link, {
      props: {
        href: 'https://example.com',
        external: true,
        target: '_self',
        children: textSnippet('External'),
      },
    });
    expect(container.querySelector('a')?.getAttribute('target')).toBe('_self');
  });

  test('does not add target when external=false', () => {
    const { container } = render(Link, {
      props: { href: '/about', children: textSnippet('About') },
    });
    expect(container.querySelector('a')?.getAttribute('target')).toBeNull();
  });

  test('adds noopener noreferrer when target="_blank" is passed without external', () => {
    // Reverse-tabnabbing guard: any link opening in a new tab gets the safe rel,
    // not just ones flagged external.
    const { container } = render(Link, {
      props: { href: 'https://example.com', target: '_blank', children: textSnippet('Blank') },
    });
    const rel = container.querySelector('a')?.getAttribute('rel') ?? '';
    expect(rel).toContain('noopener');
    expect(rel).toContain('noreferrer');
  });

  test('de-dupes rel case-insensitively (no duplicate noopener for "NoOpener")', () => {
    const { container } = render(Link, {
      props: {
        href: 'https://example.com',
        external: true,
        rel: 'NoOpener',
        children: textSnippet('External'),
      },
    });
    const rel = container.querySelector('a')?.getAttribute('rel') ?? '';
    // Only the consumer's "NoOpener" remains for that token; "noreferrer" is appended.
    expect(rel.toLowerCase().split('noopener').length - 1).toBe(1);
    expect(rel).toContain('noreferrer');
  });

  test('adds the safe rel for a case-variant target like "_BLANK"', () => {
    // HTML target keywords are case-insensitive, so _BLANK still opens a new tab and
    // must get the reverse-tabnabbing guard.
    const { container } = render(Link, {
      props: { href: 'https://example.com', target: '_BLANK', children: textSnippet('Blank') },
    });
    const rel = container.querySelector('a')?.getAttribute('rel') ?? '';
    expect(rel).toContain('noopener');
    expect(rel).toContain('noreferrer');
  });

  test('de-duplicates tokens already duplicated in a consumer rel', () => {
    const { container } = render(Link, {
      props: {
        href: 'https://example.com',
        external: true,
        rel: 'noopener noopener sponsored',
        children: textSnippet('External'),
      },
    });
    const rel = container.querySelector('a')?.getAttribute('rel') ?? '';
    expect(rel.split('noopener').length - 1).toBe(1);
    expect(rel).toContain('sponsored');
  });
});

describe('Link disabled prop', () => {
  test('renders a <span> when disabled=true', () => {
    const { container } = render(Link, {
      props: { href: '/about', disabled: true, children: textSnippet('About') },
    });
    expect(container.querySelector('span.cinder-link')).not.toBeNull();
    expect(container.querySelector('a')).toBeNull();
  });

  test('disabled span has aria-disabled="true"', () => {
    const { container } = render(Link, {
      props: { href: '/about', disabled: true, children: textSnippet('About') },
    });
    expect(container.querySelector('span')?.getAttribute('aria-disabled')).toBe('true');
  });

  test('disabled span has data-disabled attribute', () => {
    const { container } = render(Link, {
      props: { href: '/about', disabled: true, children: textSnippet('About') },
    });
    expect(container.querySelector('span')?.hasAttribute('data-disabled')).toBe(true);
  });

  test('disabled span does not have href', () => {
    const { container } = render(Link, {
      props: { href: '/about', disabled: true, children: textSnippet('About') },
    });
    // There's no <a>, so no href possible.
    expect(container.querySelector('[href]')).toBeNull();
  });

  test('disabled span does not add target or rel from external=true', () => {
    const { container } = render(Link, {
      props: {
        href: 'https://example.com',
        disabled: true,
        external: true,
        children: textSnippet('About'),
      },
    });
    const span = container.querySelector('span');
    expect(span?.getAttribute('target')).toBeNull();
    expect(span?.getAttribute('rel')).toBeNull();
  });

  test('enabled link does not render data-disabled', () => {
    const { container } = render(Link, {
      props: { href: '/about', children: textSnippet('About') },
    });
    expect(container.querySelector('[data-disabled]')).toBeNull();
  });

  test('a consumer tabindex is NOT forwarded onto the disabled <span>', () => {
    // tabindex is pulled out of rest and applied only to the enabled <a>, so a disabled
    // link can't be made focusable via a passthrough tabindex.
    const { container } = render(Link, {
      props: { href: '/about', disabled: true, tabindex: 0, children: textSnippet('About') },
    });
    expect(container.querySelector('span')?.hasAttribute('tabindex')).toBe(false);
  });

  test('a consumer tabindex IS forwarded onto the enabled <a>', () => {
    const { container } = render(Link, {
      props: { href: '/about', tabindex: -1, children: textSnippet('About') },
    });
    expect(container.querySelector('a')?.getAttribute('tabindex')).toBe('-1');
  });
});

describe('Link native attribute passthrough', () => {
  test('rest props (data-testid) are forwarded to the rendered element', () => {
    const { container } = render(Link, {
      props: { href: '/about', 'data-testid': 'my-link', children: textSnippet('About') },
    });
    expect(container.querySelector('[data-testid="my-link"]')).not.toBeNull();
  });

  test('id prop is forwarded to the <a>', () => {
    const { container } = render(Link, {
      props: { href: '/about', id: 'link-about', children: textSnippet('About') },
    });
    expect(container.querySelector('a')?.getAttribute('id')).toBe('link-about');
  });

  test('component-controlled aria-disabled on the <span> cannot be clobbered by rest spread', () => {
    // {...spanAttributes} is spread before aria-disabled in the template — the component's value wins.
    const { container } = render(Link, {
      props: {
        href: '/about',
        disabled: true,
        'aria-disabled': 'false' as never,
        children: textSnippet('About'),
      },
    });
    expect(container.querySelector('span')?.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('Link focus-visible underline affordance', () => {
  // The CSS selectors `.cinder-link[data-underline='hover']:focus-visible:not([data-disabled])`
  // and `.cinder-link[data-underline='none']:focus-visible:not([data-disabled])` both require
  // the correct data attributes to be present. These tests verify the attributes so the CSS
  // hook works correctly for keyboard users — keyboard users must see the underline on focus
  // even when `underline='hover'` or `underline='none'` hides it at rest.

  test('underline="hover" link has data-underline="hover" and no data-disabled when enabled', () => {
    const { container } = render(Link, {
      props: { href: '/about', underline: 'hover', children: textSnippet('Focus') },
    });
    const anchor = container.querySelector('a');
    expect(anchor?.getAttribute('data-underline')).toBe('hover');
    expect(anchor?.hasAttribute('data-disabled')).toBe(false);
  });

  test('underline="none" link has data-underline="none" and no data-disabled when enabled', () => {
    const { container } = render(Link, {
      props: { href: '/about', underline: 'none', children: textSnippet('Focus') },
    });
    const anchor = container.querySelector('a');
    expect(anchor?.getAttribute('data-underline')).toBe('none');
    expect(anchor?.hasAttribute('data-disabled')).toBe(false);
  });

  test('disabled link has data-disabled so focus-visible underline rule is suppressed', () => {
    const { container } = render(Link, {
      props: { href: '/about', underline: 'hover', disabled: true, children: textSnippet('Focus') },
    });
    const span = container.querySelector('span');
    expect(span?.hasAttribute('data-disabled')).toBe(true);
  });
});

describe('Link in running text', () => {
  test('a hover or none link inside a paragraph keeps its underline, so colour is never the only cue', async () => {
    const source = await Bun.file(new URL('./link.css', import.meta.url)).text();
    const css = source.replace(/\s+/g, ' ');
    expect(css).toMatch(
      /:where\(p, blockquote, figcaption, dd\) \.cinder-link:is\(\[data-underline='hover'\], \[data-underline='none'\]\):not\( \[data-disabled\], \[data-variant='more'\] \), :where\(p, blockquote, figcaption, dd\) \.cinder-link:is\(\[data-underline='hover'\], \[data-underline='none'\]\):not\( \[data-disabled\], \[data-variant='more'\] \):hover \{ text-decoration: underline; \}/,
    );
  });
});

describe('Link focus ring room and inline code', () => {
  test('the ring has room around the words, handed back by a negative margin', async () => {
    const css = await Bun.file(new URL('./link.css', import.meta.url)).text();
    const rule = declarationsFor(css, '.cinder-link');
    expect(rule.get('padding-inline')).toBe('var(--cinder-space-1)');
    expect(rule.get('margin-inline')).toBe('calc(-1 * var(--cinder-space-1))');
  });

  test('inline code in a link takes the link size', async () => {
    const css = await Bun.file(new URL('./link.css', import.meta.url)).text();
    expect(declarationsFor(css, '.cinder-link code').get('font-size')).toBe('inherit');
  });
});

describe('Link focus ring room', () => {
  test('the focused link pads its words inside the ring and hands the room back with a margin', async () => {
    const css = await Bun.file(new URL('./link.css', import.meta.url)).text();
    const rule = css.match(/\.cinder-link:focus-visible \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/padding-inline:\s*var\(--cinder-space-0-5\)/);
    expect(rule).toMatch(/margin-inline:\s*calc\(-1 \* var\(--cinder-space-0-5\)\)/);
  });
});
