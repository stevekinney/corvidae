/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { render, waitFor, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: Badge } = await import('../../../../badge/src/components/badge/badge.svelte');
const { stubCutLayout } = await import('@lostgradient/foundation/_internal/cut-layout-stub.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
// A top-level static import of 'svelte' resolves to svelte/index-server.js in Bun's
// non-browser environment, making `mount()` throw "not available on the server".
const { createRawSnippet } = await import('svelte');

const badgeCss = await Bun.file(
  new URL('../../../../badge/src/components/badge/badge.css', import.meta.url),
).text();

/** Creates a Svelte 5 Snippet that renders text content. */
function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
  }));
}

function cssRule(selector: string): string {
  const escapedSelector = selector.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return badgeCss.match(new RegExp(`${escapedSelector}\\s*\\{[^}]*\\}`))?.[0] ?? '';
}

describe('Badge', () => {
  test('renders without errors', () => {
    const { container } = render(Badge, { children: textSnippet('label') });
    expect(container.querySelector('.cinder-badge')).not.toBeNull();
  });

  test('opts into an outline without changing the effective status', async () => {
    const { container, rerender } = render(Badge, {
      props: { children: textSnippet('Done'), variant: 'success' },
    });
    const badge = container.querySelector('.cinder-badge');
    expect(badge?.hasAttribute('data-cinder-appearance')).toBe(false);

    await rerender({ appearance: 'outlined' });

    expect(badge?.getAttribute('data-cinder-appearance')).toBe('outlined');
    expect(badge?.getAttribute('data-cinder-variant')).toBe('success');
  });

  test('applies class prop alongside cinder-badge', () => {
    const { container } = render(Badge, {
      children: textSnippet('label'),
      class: 'my-custom-class',
    });
    const span = container.querySelector('.cinder-badge');
    expect(span?.getAttribute('class')).toContain('cinder-badge');
    expect(span?.getAttribute('class')).toContain('my-custom-class');
  });

  test.each(['neutral', 'success', 'warning', 'danger', 'info', 'accent'] as const)(
    'renders data-cinder-variant="%s"',
    (variant) => {
      const { container } = render(Badge, {
        children: textSnippet('label'),
        variant,
      });
      const span = container.querySelector('.cinder-badge');
      expect(span?.getAttribute('data-cinder-variant')).toBe(variant);
    },
  );

  test.each(['xs', 'sm', 'md'] as const)('renders data-cinder-size="%s"', (size) => {
    const { container } = render(Badge, {
      children: textSnippet('label'),
      size,
    });
    const span = container.querySelector('.cinder-badge');
    expect(span?.getAttribute('data-cinder-size')).toBe(size);
  });

  test('children snippet content is rendered', () => {
    const { container } = render(Badge, {
      children: textSnippet('hello badge'),
    });
    expect(container.querySelector('.cinder-badge')?.textContent).toContain('hello badge');
  });

  test('xs and sm sizes stay mechanically differentiated for count badges', () => {
    const xsRule = cssRule(".cinder-badge[data-cinder-size='xs']");
    const smRule = cssRule(".cinder-badge[data-cinder-size='sm']");

    // A word is 12px (Loupe audit decisions, 2026-12-15; it was the 11px type floor of R10-01, which
    // a count keeps): no badge sets its word at 10px or 11px.
    expect(xsRule).toContain('font-size: var(--cinder-text-xs)');
    expect(xsRule).not.toContain('0.625rem');
    expect(smRule).toContain('font-size: var(--cinder-text-xs)');
  });

  // Loupe audit round two, 2026-12-16: a fixed rem line height clipped a count at 200% text
  // (scrollHeight 21 over 14). The line height is unitless; a rem minimum keeps the resting height.
  test('xs and sm badges grow with the text and never fix their line height in rem', () => {
    for (const size of ['xs', 'sm']) {
      const rule = cssRule(`.cinder-badge[data-cinder-size='${size}']`);
      expect(rule).toMatch(/line-height: \d+(\.\d+)?;/);
      expect(rule).toMatch(/min-block-size: calc\(/);
    }
  });

  test('a count-only badge keeps 11px through data-cinder-count', () => {
    const countRule = cssRule(".cinder-badge[data-cinder-count][data-cinder-size='sm']");
    expect(countRule).toContain('font-size: var(--cinder-text-2xs)');
  });
});

describe('Badge — monospace affordance', () => {
  test('monospace=true stamps data-cinder-monospace on the root span', () => {
    const { container } = render(Badge, {
      children: textSnippet('v1.0.0'),
      monospace: true,
    });
    const span = container.querySelector('.cinder-badge');
    expect(span?.hasAttribute('data-cinder-monospace')).toBe(true);
  });

  test('monospace=false (default) does not stamp data-cinder-monospace', () => {
    const { container } = render(Badge, {
      children: textSnippet('label'),
    });
    const span = container.querySelector('.cinder-badge');
    expect(span?.hasAttribute('data-cinder-monospace')).toBe(false);
  });
});

describe('Badge — subscription state preset', () => {
  const states = [
    ['active', 'success', 'Active', 'lucide-circle-check'],
    ['trialing', 'info', 'Trialing', 'lucide-clock'],
    ['past-due', 'warning', 'Past due', 'lucide-triangle-alert'],
    ['canceled', 'neutral', 'Canceled', 'lucide-circle-x'],
    ['expired', 'danger', 'Expired', 'lucide-archive'],
    ['refunded', 'neutral', 'Refunded', 'lucide-undo-2'],
  ] as const;
  const allIconClasses = states.map(([, , , iconClass]) => iconClass);

  test.each(states)(
    'subscriptionState="%s" renders tone, state, icon, and label',
    async (subscriptionState, variant, label, iconClass) => {
      const { container } = render(Badge, { subscriptionState });
      const badge = container.querySelector('.cinder-badge');

      expect(badge?.getAttribute('data-cinder-subscription-state')).toBe(subscriptionState);
      expect(badge?.getAttribute('data-cinder-variant')).toBe(variant);
      await waitFor(() => {
        const matches = badge?.querySelectorAll(`.${iconClass}.cinder-icon-sm`);
        expect(matches?.length).toBe(1);
        expect(matches?.[0]?.getAttribute('aria-hidden')).toBe('true');
      });
      expect(badge?.innerHTML).toContain(label);

      const otherIconClasses = allIconClasses.filter((className) => className !== iconClass);
      for (const otherIconClass of otherIconClasses) {
        expect(badge?.querySelectorAll(`.${otherIconClass}`).length).toBe(0);
      }
    },
  );

  test('subscriptionState overrides the explicit variant', () => {
    const { container } = render(Badge, {
      subscriptionState: 'active',
      variant: 'danger',
    });
    expect(container.querySelector('.cinder-badge')?.getAttribute('data-cinder-variant')).toBe(
      'success',
    );
  });

  test('subscriptionState tone remains authoritative when severity is also supplied', () => {
    const { container } = render(Badge, {
      subscriptionState: 'active',
      severity: 'high',
    });
    expect(container.querySelector('.cinder-badge')?.getAttribute('data-cinder-variant')).toBe(
      'success',
    );
  });

  test('active subscription suppresses the severity CSS hook', () => {
    const { container } = render(Badge, {
      subscriptionState: 'active',
      severity: 'critical',
    });
    const badge = container.querySelector('.cinder-badge');

    expect(badge?.getAttribute('data-cinder-variant')).toBe('success');
    expect(badge?.hasAttribute('data-cinder-severity')).toBe(false);
    expect(cssRule(".cinder-badge[data-cinder-severity='critical']")).toContain(
      'var(--cinder-severity-critical-background',
    );
  });

  test.each(states.map(([state]) => state))(
    'subscriptionState="%s" suppresses the severity CSS hook',
    (subscriptionState) => {
      const { container } = render(Badge, { subscriptionState, severity: 'critical' });
      expect(container.querySelector('.cinder-badge')?.hasAttribute('data-cinder-severity')).toBe(
        false,
      );
    },
  );

  test('subscriptionState children override the preset label', async () => {
    const { container } = render(Badge, {
      subscriptionState: 'active',
      children: textSnippet('Current'),
    });
    const badge = container.querySelector('.cinder-badge');

    await waitFor(() => expect(badge?.querySelector('svg')).not.toBeNull());
    expect(badge?.textContent).toContain('Current');
    expect(badge?.textContent).not.toContain('Active');
  });

  test('subscriptionState renders its icon synchronously', () => {
    const { container } = render(Badge, { subscriptionState: 'active' });
    expect(container.querySelector('.cinder-badge svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  test('subscription state icons are sourced from @lucide/svelte, not hand-copied path data', async () => {
    const source = await Bun.file(
      new URL('../../../../badge/src/components/badge/badge.svelte', import.meta.url),
    ).text();
    // The hand-copied path-data lookup must be gone entirely — the identifier
    // shouldn't exist to import, let alone be reachable.
    expect(source).not.toContain('subscriptionStateIconPaths');
    expect(source).toMatch(
      /import\s+CircleCheck\s+from\s+['"]@lucide\/svelte\/icons\/circle-check['"]/,
    );
  });
});

describe('Badge — omitted children (runtime safety net)', () => {
  test('renders without throwing when children is omitted (JS consumer safety)', () => {
    // children: Snippet is required in TypeScript, but the optional-chain guard
    // ensures a JS consumer who omits it gets an empty badge rather than a crash.
    const { container } = render(Badge, { variant: 'info' } as never);
    expect(container.querySelector('.cinder-badge')).not.toBeNull();
  });
});

describe('Badge — hugs its text inside a grid or flex parent (COR-1821)', () => {
  function baseRule(): string {
    const match = /\.cinder-badge\s*\{(?<block>[^}]*)\}/.exec(badgeCss);
    const block = match?.groups?.['block'];
    if (block === undefined) throw new Error('Missing the .cinder-badge base rule');
    return block;
  }

  test('a Badge in a grid cell stays text width', () => {
    // A grid item is blockified and stretched across its cell unless it sizes itself. The base
    // rule sizes the badge to its content so no grid or flex parent can widen it.
    expect(baseRule()).toMatch(/inline-size:\s*fit-content;/);
  });

  test('the badge still lays out as an inline flex box that does not shrink below its text', () => {
    expect(baseRule()).toMatch(/display:\s*inline-flex;/);
    expect(baseRule()).toMatch(/white-space:\s*nowrap;/);
  });

  test('no size or variant rule widens the badge again', () => {
    // A minimum or maximum only bounds the badge; it never widens it.
    const sizing = [...badgeCss.matchAll(/(?<![-\w])(?:inline-size|width)\s*:\s*([^;]+);/g)].map(
      (match) => match[1]?.trim(),
    );
    expect(sizing).toEqual(['fit-content']);
    expect(badgeCss).not.toMatch(/(?:flex-grow|align-self|justify-self)\s*:/);
  });
});

describe('Badge truncate', () => {
  const longTag = `responsive-tag-${'t'.repeat(200)}`;
  let restoreLayout: () => void = () => {};
  beforeEach(() => {
    restoreLayout = stubCutLayout(true);
  });
  afterEach(() => restoreLayout());

  test('a label that is not cut has no tab stop and no tooltip', async () => {
    restoreLayout();
    restoreLayout = stubCutLayout(false);
    const { container } = render(Badge, { truncate: true, children: textSnippet('beta') });
    const label = container.querySelector('.cinder-badge__label') as HTMLElement;
    expect(label.hasAttribute('tabindex')).toBe(false);
    await fireEvent.focus(label);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  test('a cut label holding a link is one stop: the link opens the full text', async () => {
    const { container } = render(Badge, {
      truncate: true,
      children: createRawSnippet(() => ({
        render: () => `<a href="#tag">${longTag}</a>`,
      })),
    });
    const label = container.querySelector('.cinder-badge__label') as HTMLElement;
    const link = label.querySelector('a') as HTMLElement;
    expect(label.hasAttribute('tabindex')).toBe(false);
    await waitFor(() => expect(link.hasAttribute('aria-describedby')).toBe(true));
    await fireEvent.focus(link);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(longTag),
    );
  });

  test('wraps the label so it can end with an ellipsis, focusable, with no native title', async () => {
    const { container } = render(Badge, { truncate: true, children: textSnippet(longTag) });
    const badge = container.querySelector('.cinder-badge');
    expect(badge?.hasAttribute('data-cinder-truncate')).toBe(true);
    const label = badge?.querySelector('.cinder-badge__label') as HTMLElement;
    expect(label.textContent?.trim()).toBe(longTag);
    expect(label.hasAttribute('title')).toBe(false);
    await waitFor(() => expect(label.getAttribute('tabindex')).toBe('0'));
  });

  test('opens the whole label in a tooltip on keyboard focus', async () => {
    const { container } = render(Badge, { truncate: true, children: textSnippet(longTag) });
    const label = container.querySelector('.cinder-badge__label') as HTMLElement;
    await fireEvent.focus(label);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(longTag),
    );
  });

  test('is reachable by focus inside a link', async () => {
    const link = document.createElement('a');
    link.href = '#tag';
    document.body.append(link);
    render(Badge, { target: link, props: { truncate: true, children: textSnippet(longTag) } });
    const label = link.querySelector('.cinder-badge__label') as HTMLElement;
    await fireEvent.focus(label);
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe(longTag),
    );
  });

  test('inside a Tooltip it shows that tooltip alone: one hover text, no title', async () => {
    const { default: Fixture } =
      await import('../../../../badge/src/components/badge/badge-in-tooltip.fixture.svelte');
    const { container } = render(Fixture, { label: longTag });
    const label = container.querySelector('.cinder-badge__label') as HTMLElement;
    expect(label.hasAttribute('title')).toBe(false);
    await fireEvent.focus(label);
    await waitFor(() => expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1));
    expect(document.querySelector('[role="tooltip"]')?.textContent?.trim()).toBe('Outer hint');
  });

  test('draws the focus ring around the whole badge, not on the label inside the pill', () => {
    expect(badgeCss).toMatch(
      /\.cinder-badge:has\(> \.cinder-badge__label:focus-visible\) \{[^}]*box-shadow: var\(--_cinder-focus-ring-shadow\);/,
    );
    expect(badgeCss).toMatch(/\.cinder-badge__label:focus-visible \{\s*outline: none;\s*\}/);
  });

  test('leaves a badge without truncate as it was', () => {
    const { container } = render(Badge, { children: textSnippet('Ready') });
    const badge = container.querySelector('.cinder-badge');
    expect(badge?.hasAttribute('data-cinder-truncate')).toBe(false);
    expect(badge?.querySelector('.cinder-badge__label')).toBeNull();
  });

  test('stays within its width and keeps an icon whole', () => {
    expect(badgeCss).toMatch(
      /\.cinder-badge\[data-cinder-truncate\]\s*\{[^}]*max-inline-size:\s*100%;/,
    );
    expect(badgeCss).toMatch(/\.cinder-badge__label\s*\{[^}]*text-overflow:\s*ellipsis;/);
    expect(badgeCss).toMatch(/\.cinder-badge > svg\s*\{[^}]*flex-shrink:\s*0;/);
  });

  test('keeps a leading icon on the label line, before its text', () => {
    const { container } = render(Badge, {
      truncate: true,
      children: createRawSnippet(() => ({
        render: () => '<span><svg aria-hidden="true"></svg>Active</span>',
      })),
    });
    expect(container.querySelector('.cinder-badge__label svg')).not.toBeNull();
    expect(badgeCss).toMatch(/\.cinder-badge__label > svg\s*\{[^}]*display:\s*inline-block;/);
  });
});

describe('Badge — the info variant is neutral (COR-2314)', () => {
  test('info shares the neutral rule, so it paints the neutral status tokens, not the accent', () => {
    const rule = cssRule(".cinder-badge[data-cinder-variant='info']");
    expect(rule).toContain('background: var(--cinder-status-neutral-background);');
    expect(rule).toContain('color: var(--cinder-status-neutral-text);');
    expect(rule).not.toContain('--cinder-accent');
  });

  test('no rule paints a badge with the info status tokens', () => {
    expect(badgeCss).not.toContain('--cinder-status-info');
  });
});

describe('Badge — the variants example', () => {
  test('shows no pill that paints the same as another (info is an alias of neutral)', async () => {
    const example = await Bun.file(
      new URL(
        '../../../../examples/src/components/badge/examples/variants.example.svelte',
        import.meta.url,
      ),
    ).text();
    expect(example).not.toContain('variant="info"');
    expect(example).toContain('variant="accent"');
  });
});

describe('Badge size steps', () => {
  test('the small badge takes more inline padding than the extra-small one', async () => {
    const css = await Bun.file(
      new URL('../../../../badge/src/components/badge/badge.css', import.meta.url),
    ).text();
    expect(css).toMatch(/\[data-cinder-size='sm'\] \{[^}]*padding: 0 var\(--cinder-space-1-5\);/s);
  });
});
