/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Footer } = await import('./footer.svelte');
const { default: RssIcon } = await import('../../test/fixtures/social-icon-fixture.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
const svelte = await import('svelte');

afterEach(() => cleanup());

describe('Footer', () => {
  test('renders footer semantics and groups', () => {
    const { container } = render(Footer, {
      brand: 'Acme',
      description: 'Build better interfaces.',
      groups: [
        { id: 'product', title: 'Product', links: [{ id: 'docs', label: 'Docs', href: '/docs' }] },
      ],
      legalLinks: [{ id: 'privacy', label: 'Privacy', href: '/privacy' }],
      copyright: '© 2026 Acme',
    });

    const footer = container.querySelector('footer');
    expect(footer).not.toBeNull();
    expect(footer?.getAttribute('aria-label')).toBe('Footer');
    expect(container.textContent).toContain('Acme');
    expect(container.textContent).toContain('Product');
    expect(container.textContent).toContain('Privacy');
  });

  test('omits the brand section when no brand or description is provided', () => {
    const { container } = render(Footer, {});
    expect(container.querySelector('.cinder-footer__brand')).toBeNull();
  });

  test('omits the groups section when groups is empty', () => {
    const { container } = render(Footer, { groups: [] });
    expect(container.querySelector('.cinder-footer__groups')).toBeNull();
  });

  test('omits the legal row when there is no copyright and no legal links', () => {
    const { container } = render(Footer, { legalLinks: [] });
    expect(container.querySelector('.cinder-footer__legal')).toBeNull();
  });

  test('renders one nav per group and links each anchor to its source href', () => {
    const groups = [
      {
        id: 'product',
        title: 'Product',
        links: [
          { id: 'docs', label: 'Docs', href: '/docs' },
          { id: 'pricing', label: 'Pricing', href: '/pricing' },
        ],
      },
      {
        id: 'company',
        title: 'Company',
        links: [
          { id: 'about', label: 'About', href: '/about' },
          { id: 'careers', label: 'Careers', href: '/careers' },
        ],
      },
    ];
    const { container } = render(Footer, { groups });

    const navs = container.querySelectorAll('nav');
    expect(navs.length).toBe(2);

    for (const group of groups) {
      for (const link of group.links) {
        const anchor = Array.from(container.querySelectorAll('a.cinder-footer__link')).find(
          (element) => element.textContent === link.label,
        );
        expect(anchor?.getAttribute('href')).toBe(link.href);
      }
    }
  });

  test('CIN-124: resting spacing forms a strictly increasing related-to-unrelated hierarchy', async () => {
    // Regression for CIN-124: proximity should communicate relationship.
    // Same-group links (most related) < sibling nav groups < brand-to-groups
    // (still related, inside .cinder-footer__main) < main-to-legal (the
    // least related pairing, and the only one reinforced by a rule/padding
    // boundary too). Each step must resolve to a distinct px value so no two
    // relationships of different closeness collapse onto the same gap --
    // that collision (both using --cinder-space-6) is exactly what made
    // CIN-124 still real. Asserted against the shipped CSS source (not
    // computed styles) because this test does not load a real CSS engine;
    // the resting layout math itself is covered by
    // components/footer/browser/tests/footer-layout.playwright.ts.
    const css = await Bun.file(new URL('./footer.css', import.meta.url)).text();

    // Derived from tokens-base.css rather than transcribed. A hard-coded map duplicates
    // the scale, so a retune of the spacing tokens would have to be mirrored here by
    // hand -- and until it was, this test would compare the footer's real gaps against
    // stale numbers and report a hierarchy break that does not exist.
    const tokensCss = await Bun.file(
      new URL(import.meta.resolve('@lostgradient/tokens/tokens-base.css')),
    ).text();

    const tokenPx: Record<string, number> = {};
    for (const match of tokensCss.matchAll(/(--cinder-space-\d+):\s*([\d.]+)rem/g)) {
      const [, name, rem] = match;
      // Capture groups are `string | undefined` under noUncheckedIndexedAccess even
      // though this pattern cannot match without them.
      if (name === undefined || rem === undefined) continue;
      // 1rem = 16px at the root font size these tokens are authored against; only the
      // ORDERING of these values is asserted below, so the multiplier just has to be
      // consistent.
      tokenPx[name] = Number.parseFloat(rem) * 16;
    }

    // Fail loudly if the scale stops being readable, rather than silently comparing
    // undefined values.
    for (const required of [
      '--cinder-space-2',
      '--cinder-space-4',
      '--cinder-space-6',
      '--cinder-space-8',
    ]) {
      expect(tokenPx[required]).toBeGreaterThan(0);
    }

    function gapTokenFor(selector: string): string {
      // Escape every regex metacharacter, matching the repo's cssRuleBody() helpers
      // (see chip.test.ts). Escaping only `.` and `#` would break the moment a selector
      // here grows a `:where(...)`, an attribute matcher, or a `+`/`~` combinator.
      const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const block = css.match(new RegExp(`${escapedSelector}\\s*\\{([^}]*)\\}`))?.[1];
      // Tolerate the fallback form too -- `var(--cinder-space-4, 1rem)` names the same
      // token and expresses the same hierarchy, so matching only the bare form would
      // fail this test on a change that is not a regression.
      const token = block?.match(/gap:\s*var\(\s*(--cinder-space-\d+)\s*[,)]/)?.[1];
      if (!token) {
        throw new Error(`Expected a --cinder-space-* gap token on ${selector}`);
      }
      return token;
    }

    const listToken = gapTokenFor('.cinder-footer__list');
    const groupsToken = gapTokenFor('.cinder-footer__groups');
    const mainToken = gapTokenFor('.cinder-footer__main');
    const footerToken = gapTokenFor('.cinder-footer');

    function pxFor(token: string, selector: string): number {
      const px = tokenPx[token];
      if (px === undefined) {
        throw new Error(`Unmapped spacing token ${token} on ${selector}`);
      }
      return px;
    }

    const listPx = pxFor(listToken, '.cinder-footer__list');
    const groupsPx = pxFor(groupsToken, '.cinder-footer__groups');
    const mainPx = pxFor(mainToken, '.cinder-footer__main');
    const footerPx = pxFor(footerToken, '.cinder-footer');

    expect(listPx).toBeLessThan(groupsPx);
    expect(groupsPx).toBeLessThan(mainPx);
    expect(mainPx).toBeLessThan(footerPx);

    // The main-to-legal gap must not reuse the same token as any
    // related-sibling gap inside .cinder-footer__main.
    expect(footerToken).not.toBe(mainToken);
    expect(footerToken).not.toBe(groupsToken);
    expect(footerToken).not.toBe(listToken);

    // The main-to-legal boundary keeps its own rule + padding — but scoped to that
    // boundary, not to the legal row itself. A legal-only footer omits
    // `.cinder-footer__main` entirely, and an unconditional border there would draw a
    // divider above the only content in the footer.
    const boundaryBlock =
      css.match(/\.cinder-footer__main \+ \.cinder-footer__legal\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(boundaryBlock).toContain(
      'border-top: var(--cinder-border-width) solid var(--cinder-border-muted)',
    );
    expect(boundaryBlock).toContain('padding-top: var(--cinder-space-2)');

    // And the bare legal rule must NOT carry them, or the sibling scoping is moot.
    //
    // Matched by EXACT selector rather than by substring. `.cinder-footer__legal` is a
    // suffix of `.cinder-footer__main + .cinder-footer__legal`, so a plain substring
    // match finds the boundary rule instead and this assertion inverts — it would then
    // demand the boundary rule NOT carry the separator it exists to apply. A previous
    // version anchored on a leading newline to dodge that, which worked but tied the
    // match to whitespace; comparing the trimmed selector says what is actually meant.
    // Comments are stripped first so a selector capture cannot absorb the prose above it.
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const legalBlock =
      [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(
        (rule) => rule[1]?.trim() === '.cinder-footer__legal',
      )?.[2] ?? '';
    expect(legalBlock).not.toBe('');
    expect(legalBlock).not.toContain('border-top:');
    expect(legalBlock).not.toContain('padding-top:');
  });

  test('a legal-only footer omits the main wrapper entirely', () => {
    // `copyright`/`legalLinks` without brand, description, or groups is a valid
    // combination. An unconditional `.cinder-footer__main` would still be a grid item
    // there, so the root's (now larger) main-to-legal gap would open blank space above
    // the legal row with no main region to separate it from -- the widened gap making
    // the empty wrapper more visible, not less.
    const { container } = render(Footer, {
      copyright: '© 2026 Example',
      legalLinks: [{ id: 'privacy', label: 'Privacy', href: '/privacy' }],
    });

    expect(container.querySelector('.cinder-footer__main')).toBeNull();
    expect(container.querySelector('.cinder-footer__legal')).not.toBeNull();
    expect(container.querySelector('.cinder-footer__legal')?.textContent).toContain('Privacy');

    // And the legal row must not be preceded by a `.cinder-footer__main` sibling, which
    // is what the separator rule keys on. Without a main region there is nothing above
    // the legal row to separate it FROM, so drawing a divider there would double up with
    // the footer's own top border.
    const legal = container.querySelector('.cinder-footer__legal');
    expect(legal?.previousElementSibling).toBeNull();
  });

  test('the main wrapper renders as soon as any of its three sources is present', () => {
    // The guard is a three-way OR; a regression that narrowed it to `brand` alone would
    // silently drop a groups-only or description-only footer's entire main region.
    // Rendered separately rather than over an array of prop objects: a mixed array
    // widens to a union that `exactOptionalPropertyTypes` rejects.
    const brandOnly = render(Footer, { brand: 'Example' });
    expect(brandOnly.container.querySelector('.cinder-footer__main')).not.toBeNull();
    brandOnly.unmount();

    const descriptionOnly = render(Footer, { description: 'A description' });
    expect(descriptionOnly.container.querySelector('.cinder-footer__main')).not.toBeNull();
    descriptionOnly.unmount();

    const groupsOnly = render(Footer, {
      groups: [
        {
          id: 'product',
          title: 'Product',
          links: [{ id: 'docs', label: 'Docs', href: '/docs' }],
        },
      ],
    });
    expect(groupsOnly.container.querySelector('.cinder-footer__main')).not.toBeNull();
    groupsOnly.unmount();
  });

  test('the copyright and the legal links share one line height and the copyright wraps', async () => {
    const { container } = render(Footer, {
      copyright: '© 2026 Acme',
      legalLinks: [{ id: 'privacy', label: 'Privacy', href: '/privacy' }],
    });
    expect(
      container.querySelector('.cinder-footer__legal > .cinder-footer__copyright'),
    ).not.toBeNull();
    const source = await Bun.file(new URL('./footer.css', import.meta.url)).text();
    const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(
      /\.cinder-footer__legal\s*\{[^}]*line-height:\s*var\(--cinder-leading-normal\)/,
    );
    expect(css).toMatch(
      /\.cinder-footer__legal > \.cinder-footer__copyright,\s*\.cinder-footer__legal-links\s*\{[^}]*min-inline-size:\s*0/,
    );
    // Wrapped onto its own line the icon row pulls its start out as well as its end.
    expect(css).toMatch(
      /@container cinder-footer \(width < 40rem\)\s*\{\s*\.cinder-footer__legal > \.cinder-footer__social\s*\{\s*margin-inline-start:/,
    );
  });

  test('the legal row shares one centre line with the icon row, and stacked links reach the touch target', async () => {
    const css = await Bun.file(new URL('./footer.css', import.meta.url)).text();
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const legal = rules.find((rule) => rule[1]?.trim() === '.cinder-footer__legal')?.[2] ?? '';
    expect(legal).toContain('align-items: center');
    expect(legal).not.toContain('baseline');
    // The icon row ends the legal row only where it fits beside the words.
    expect(withoutComments).toMatch(
      /@container cinder-footer \(min-width: 40rem\)\s*\{\s*\.cinder-footer__legal > \.cinder-footer__social\s*\{\s*margin-inline-start: auto;/,
    );
    expect(withoutComments).toMatch(
      /@media \(any-pointer: coarse\)\s*\{\s*\.cinder-footer__list \.cinder-footer__link\s*\{[^}]*min-block-size: var\(--cinder-touch-target-min\)/,
    );
  });

  describe('marketing additions', () => {
    const { createRawSnippet } = svelte;
    const markup = (html: string) => createRawSnippet(() => ({ render: () => html }));
    const groups = [
      {
        id: 'product',
        title: 'Product',
        links: [
          { id: 'docs', label: 'Docs', href: '/docs' },
          { id: 'pricing', label: 'Pricing', href: '/pricing' },
        ],
      },
      { id: 'company', title: 'Company', links: [{ id: 'about', label: 'About', href: '/about' }] },
    ];
    const legalLinks = [{ id: 'privacy', label: 'Privacy', href: '/privacy' }];
    const social = [
      { id: 'feed', label: 'Acme feed', href: 'https://acme.example/feed', icon: RssIcon },
      { id: 'blog', label: 'Acme blog', href: 'https://acme.example/blog', icon: RssIcon },
    ];

    test('adds nothing to the DOM when the new props are absent', () => {
      const { container } = render(Footer, {
        brand: 'Acme',
        groups,
        legalLinks,
        copyright: '© 2026',
      });
      const footer = container.querySelector('footer');
      expect(footer?.hasAttribute('data-cinder-layout')).toBe(false);
      for (const region of ['logo', 'aside', 'social', 'centered']) {
        expect(container.querySelector(`.cinder-footer__${region}`)).toBeNull();
      }
      expect(
        container.querySelector('.cinder-footer__main')?.hasAttribute('data-cinder-aside'),
      ).toBe(false);
    });

    test('draws the logo above the brand text in the brand column', () => {
      const { container } = render(Footer, {
        brand: 'Acme',
        logo: markup('<svg role="img" aria-label="Acme logo"></svg>'),
      });
      const brand = container.querySelector('.cinder-footer__brand');
      expect([...(brand?.children ?? [])].map((child) => child.className)).toEqual([
        'cinder-footer__logo',
        'cinder-footer__brand-title',
      ]);
    });

    test('a logo alone is enough to draw the brand column', () => {
      const { container } = render(Footer, { logo: markup('<svg></svg>') });
      expect(container.querySelector('.cinder-footer__main .cinder-footer__brand')).not.toBeNull();
    });

    test('names each social icon link by its label and hides the icon', () => {
      const { container } = render(Footer, { social, copyright: '© 2026' });
      const links = [...container.querySelectorAll('.cinder-footer__legal a')];
      expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
        'Acme feed',
        'Acme blog',
      ]);
      expect(links.map((link) => link.getAttribute('href'))).toEqual([
        'https://acme.example/feed',
        'https://acme.example/blog',
      ]);
      for (const link of links) {
        expect(link.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
        expect(link.textContent?.trim()).toBe('');
      }
    });

    test('draws the legal row for social links alone', () => {
      const { container } = render(Footer, { social });
      expect(
        container.querySelector('.cinder-footer__legal .cinder-footer__social'),
      ).not.toBeNull();
    });

    test('puts the aside last in the main region', () => {
      const { container } = render(Footer, {
        brand: 'Acme',
        groups,
        aside: markup('<form aria-label="Newsletter"></form>'),
      });
      const main = container.querySelector('.cinder-footer__main');
      expect(main?.hasAttribute('data-cinder-aside')).toBe(true);
      expect(main?.lastElementChild?.className).toBe('cinder-footer__aside');
      expect(main?.lastElementChild?.querySelector('form')).not.toBeNull();
    });

    test('the centred layout draws one row of every group link then the legal links', () => {
      const { container } = render(Footer, {
        layout: 'centered',
        brand: 'Acme',
        groups,
        legalLinks,
        social,
        copyright: '© 2026 Acme',
      });
      const footer = container.querySelector('footer');
      expect(footer?.getAttribute('data-cinder-layout')).toBe('centered');
      expect(container.querySelector('.cinder-footer__main')).toBeNull();
      expect(container.querySelector('.cinder-footer__group-title')).toBeNull();
      const row = [...container.querySelectorAll('.cinder-footer__center-links a')];
      expect(row.map((link) => link.textContent)).toEqual(['Docs', 'Pricing', 'About', 'Privacy']);
      const centered = container.querySelector('.cinder-footer__centered');
      expect(
        [...(centered?.children ?? [])].map((child) => child.className || child.tagName),
      ).toEqual([
        'cinder-footer__brand',
        'NAV',
        'cinder-footer__social',
        'cinder-footer__copyright',
      ]);
    });

    test('the centred layout draws no wrapper for content it was not given', () => {
      const { container } = render(Footer, { layout: 'centered', copyright: '© 2026 Acme' });
      expect(container.querySelector('nav')).toBeNull();
      expect(container.querySelector('.cinder-footer__brand')).toBeNull();
      expect(container.querySelector('.cinder-footer__social')).toBeNull();
      expect(container.querySelector('.cinder-footer__copyright')?.textContent).toBe('© 2026 Acme');
    });
  });
});

describe('Footer legal row alignment', () => {
  test('the legal links carry no list-item margin, so their box matches the copyright', async () => {
    const css = await Bun.file(new URL('./footer.css', import.meta.url)).text();
    expect(css).toMatch(/\.cinder-footer__legal-links > li\s*\{[^}]*margin:\s*0/);
  });

  test('a footer link pads its focus ring above and below the words', async () => {
    const css = await Bun.file(new URL('./footer.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-footer__link\s*\{[^}]*padding-block:\s*var\(--cinder-space-0-5\)/,
    );
  });
});
