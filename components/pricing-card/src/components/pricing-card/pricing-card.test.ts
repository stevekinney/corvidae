/// <reference lib="dom" />
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: PricingCard } = await import('./pricing-card.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const BASE_PROPS = {
  name: 'Pro',
  price: '$9/mo',
  features: ['Unlimited projects', '10 GB storage', 'Priority support'],
  callToActionLabel: 'Get started',
  onPlanSelect: () => {},
};

describe('PricingCard', () => {
  test('renders the plan name', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    expect(container.querySelector('.cinder-pricing-card__name')?.textContent).toBe('Pro');
  });

  test('renders the price', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    expect(container.querySelector('.cinder-pricing-card__price')?.textContent).toBe('$9/mo');
  });

  test('renders all features in the list', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    const items = container.querySelectorAll('.cinder-pricing-card__feature');
    expect(items).toHaveLength(3);
    expect(items[0]?.textContent?.trim()).toBe('Unlimited projects');
    expect(items[1]?.textContent?.trim()).toBe('10 GB storage');
    expect(items[2]?.textContent?.trim()).toBe('Priority support');
  });

  test('renders the CTA as a button element displaying the callToActionLabel label', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    // The cinder Button renders a real <button>
    const button = container.querySelector('.cinder-pricing-card__footer button');
    expect(button).not.toBeNull();
    expect(button?.tagName).toBe('BUTTON');
    expect(button?.textContent).toContain('Get started');
  });

  test('CTA button calls onPlanSelect when clicked', async () => {
    const onPlanSelect = mock(() => {});
    const { container } = render(PricingCard, { props: { ...BASE_PROPS, onPlanSelect } });
    const button = container.querySelector('.cinder-pricing-card__footer button');
    expect(button).not.toBeNull();
    await fireEvent.click(button!);
    expect(onPlanSelect).toHaveBeenCalledTimes(1);
  });

  test('caveat renders when provided', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, caveat: 'Results may vary.' },
    });
    const caveat = container.querySelector('.cinder-pricing-card__caveat');
    expect(caveat).not.toBeNull();
    expect(caveat?.textContent).toBe('Results may vary.');
  });

  test('caveat has data-cinder-caveat attribute for CSS targeting', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, caveat: 'Terms apply.' },
    });
    const caveat = container.querySelector('[data-cinder-caveat]');
    expect(caveat).not.toBeNull();
  });

  test('caveat is absent when not provided', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    expect(container.querySelector('.cinder-pricing-card__caveat')).toBeNull();
  });

  test('selected=true sets data-cinder-selected on root', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS, selected: true } });
    const root = container.querySelector('.cinder-pricing-card');
    expect(root?.hasAttribute('data-cinder-selected')).toBe(true);
  });

  test('selected=true sets aria-current="true" on root', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS, selected: true } });
    const root = container.querySelector('.cinder-pricing-card');
    expect(root?.getAttribute('aria-current')).toBe('true');
  });

  test('selected=false (default) does not set data-cinder-selected', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    const root = container.querySelector('.cinder-pricing-card');
    expect(root?.hasAttribute('data-cinder-selected')).toBe(false);
  });

  test('selected=false (default) does not set aria-current', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    const root = container.querySelector('.cinder-pricing-card');
    expect(root?.hasAttribute('aria-current')).toBe(false);
  });

  test('applies class prop alongside cinder-pricing-card', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, class: 'my-custom-class' },
    });
    const root = container.querySelector('.cinder-pricing-card');
    expect(root?.classList.contains('cinder-pricing-card')).toBe(true);
    expect(root?.classList.contains('my-custom-class')).toBe(true);
  });

  test('rest props are applied to the root element', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, 'data-testid': 'pricing-card-pro' },
    });
    expect(container.querySelector('[data-testid="pricing-card-pro"]')).not.toBeNull();
  });

  test('features list is not empty by default in tests', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    const list = container.querySelector('.cinder-pricing-card__features');
    expect(list).not.toBeNull();
    expect(list?.querySelectorAll('li')).toHaveLength(3);
  });

  test('caveat is visually distinct from feature items', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, caveat: 'Disclaimer text' },
    });
    // Caveat is a <p>, features are <li> — structurally distinct
    const caveat = container.querySelector('.cinder-pricing-card__caveat');
    expect(caveat?.tagName).toBe('P');
    const features = container.querySelectorAll('.cinder-pricing-card__feature');
    expect(features).toHaveLength(3);
  });
});

// BASE_PROPS without onPlanSelect, for cases exercising the optional-when-href-is-set path.
const { onPlanSelect: _unusedOnPlanSelect, ...BASE_PROPS_NO_SELECT } = BASE_PROPS;

describe('PricingCard href CTA', () => {
  test('renders a plain button when href is not provided', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS } });
    const cta = container.querySelector(
      '.cinder-pricing-card__footer a, .cinder-pricing-card__footer button',
    );
    expect(cta?.tagName).toBe('BUTTON');
  });

  test('renders the CTA as an anchor when href is provided', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS_NO_SELECT, href: '/signup' },
    });
    const anchor = container.querySelector('.cinder-pricing-card__footer a');
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute('href')).toBe('/signup');
    expect(anchor?.textContent).toContain('Get started');
  });

  test('forwards target and rel to the CTA anchor, scoped to the anchor only', () => {
    const { container } = render(PricingCard, {
      props: {
        ...BASE_PROPS_NO_SELECT,
        href: '/signup',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
    });
    const anchor = container.querySelector('.cinder-pricing-card__footer a');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
    // Not spread onto the root element.
    const root = container.querySelector('.cinder-pricing-card');
    expect(root?.hasAttribute('target')).toBe(false);
    expect(root?.hasAttribute('rel')).toBe(false);
  });

  test('target="_blank" with no rel auto-composes rel="noopener noreferrer" (reverse-tabnabbing guard)', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS_NO_SELECT, href: '/signup', target: '_blank' },
    });
    const anchor = container.querySelector('.cinder-pricing-card__footer a');
    const relTokens = (anchor?.getAttribute('rel') ?? '').split(/\s+/);
    expect(relTokens).toContain('noopener');
    expect(relTokens).toContain('noreferrer');
  });

  test('target="_blank" merges into a consumer-supplied rel, deduplicating tokens (mirrors grid-list-item)', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS_NO_SELECT, href: '/signup', target: '_blank', rel: 'external' },
    });
    const anchor = container.querySelector('.cinder-pricing-card__footer a');
    const relTokens = (anchor?.getAttribute('rel') ?? '').split(/\s+/);
    expect(relTokens).toContain('external');
    expect(relTokens).toContain('noopener');
    expect(relTokens).toContain('noreferrer');
    // no duplicates
    expect(new Set(relTokens).size).toBe(relTokens.length);
  });

  test('non-_blank target does not inject security tokens into rel', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS_NO_SELECT, href: '/signup', target: '_self', rel: 'external' },
    });
    const anchor = container.querySelector('.cinder-pricing-card__footer a');
    const relTokens = (anchor?.getAttribute('rel') ?? '').split(/\s+/);
    expect(relTokens).not.toContain('noopener');
    expect(relTokens).not.toContain('noreferrer');
    expect(relTokens).toContain('external');
  });

  test('onPlanSelect still fires when both href and onPlanSelect are passed', async () => {
    const onPlanSelect = mock(() => {});
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, href: '/signup', onPlanSelect },
    });
    const anchor = container.querySelector('.cinder-pricing-card__footer a');
    expect(anchor).not.toBeNull();
    await fireEvent.click(anchor!);
    expect(onPlanSelect).toHaveBeenCalledTimes(1);
  });

  test('does not throw when href is set and onPlanSelect is omitted', () => {
    expect(() =>
      render(PricingCard, {
        props: { ...BASE_PROPS_NO_SELECT, href: '/signup' },
      }),
    ).not.toThrow();
  });
});

describe('PricingCard each-key behavior', () => {
  test('deduplicates features and emits a devWarn when duplicate values are present', async () => {
    // With $derived.by dedup, the component never passes duplicates to the keyed
    // {#each}, so Svelte cannot throw each_key_duplicate. The test asserts that:
    //   1. No crash occurs (no try/catch needed).
    //   2. Only the first occurrence of each value is rendered.
    //   3. The devWarn fires so the developer is notified.
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(PricingCard, {
        props: { ...BASE_PROPS, features: ['Feature A', 'Feature B', 'Feature A'] },
      });
      // Renders the deduped list — 'Feature A' only once.
      const items = container.querySelectorAll('.cinder-pricing-card__feature');
      expect(items).toHaveLength(2);
      expect(items[0]?.textContent?.trim()).toBe('Feature A');
      expect(items[1]?.textContent?.trim()).toBe('Feature B');
      // devWarn fires exactly once to notify the developer.
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Duplicate feature values'));
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('does not warn when all feature values are unique', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      render(PricingCard, { props: { ...BASE_PROPS } });
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('renders updated features when list is filtered', async () => {
    const { container, rerender } = render(PricingCard, {
      props: { ...BASE_PROPS, features: ['Alpha', 'Beta', 'Gamma'] },
    });
    let items = container.querySelectorAll('.cinder-pricing-card__feature');
    expect(items).toHaveLength(3);

    await rerender({ ...BASE_PROPS, features: ['Alpha', 'Gamma'] });
    items = container.querySelectorAll('.cinder-pricing-card__feature');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent?.trim()).toBe('Alpha');
    expect(items[1]?.textContent?.trim()).toBe('Gamma');
  });
});

describe('PricingCard CSS contract', () => {
  test('CSS is wrapped in @layer cinder.components', async () => {
    const css = await Bun.file(new URL('./pricing-card.css', import.meta.url)).text();
    expect(css).toContain('@layer cinder.components');
  });

  test('selected state uses accent token not raw color', async () => {
    const css = await Bun.file(new URL('./pricing-card.css', import.meta.url)).text();
    const selectedBlock =
      css.match(/\[data-cinder-selected\][^{]*\{[^}]*\}/)?.[0] ??
      css.match(/data-cinder-selected[^}]*\}/g)?.[0] ??
      '';
    // Should use token-based accent, not raw color value
    expect(css).toContain('var(--cinder-accent-solid)');
    // Should not use raw hex or rgb colors
    expect(selectedBlock).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
  });

  test('caveat uses text-subtle token', async () => {
    const css = await Bun.file(new URL('./pricing-card.css', import.meta.url)).text();
    const caveatBlock = css.match(/\.cinder-pricing-card__caveat\s*\{[^}]*\}/)?.[0] ?? '';
    expect(caveatBlock).toContain('var(--cinder-text-subtle)');
  });

  test('draws no description, period, badge or featured attribute when none are given', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS, price: 'Free' } });
    const root = container.querySelector('.cinder-pricing-card');
    expect(container.querySelector('.cinder-pricing-card__description')).toBeNull();
    expect(container.querySelector('.cinder-pricing-card__period')).toBeNull();
    expect(container.querySelector('.cinder-badge')).toBeNull();
    expect(root?.hasAttribute('data-cinder-featured')).toBe(false);
  });

  test('renders the description under the name and the period inside the price', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, price: '$15', period: '/month', description: 'For small teams.' },
    });
    expect(container.querySelector('.cinder-pricing-card__description')?.textContent).toBe(
      'For small teams.',
    );
    const price = container.querySelector('.cinder-pricing-card__price');
    expect(price?.textContent?.trim()).toBe('$15/month');
    expect(price?.querySelector('.cinder-pricing-card__period')?.textContent).toBe('/month');
  });

  test('a period written into the price is set apart like the period prop, and a plain price is not split', () => {
    const written = render(PricingCard, { props: { ...BASE_PROPS, price: '$9/mo' } });
    expect(written.container.querySelector('.cinder-pricing-card__period')?.textContent).toBe(
      '/mo',
    );
    cleanup();
    const free = render(PricingCard, { props: { ...BASE_PROPS, price: 'Free' } });
    expect(free.container.querySelector('.cinder-pricing-card__period')).toBeNull();
    cleanup();
    const explicit = render(PricingCard, { props: { ...BASE_PROPS, price: '$9', period: '/yr' } });
    expect(explicit.container.querySelector('.cinder-pricing-card__period')?.textContent).toBe(
      '/yr',
    );
  });

  test.each([
    ['$9/mo', '/mo', true],
    ['$9 / month', ' / month', false],
    ['29 € / par mois', ' / par mois', false],
  ])('styles the period of %s and keeps the text as written', (price, unit, separate) => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS, price } });
    const period = container.querySelector('.cinder-pricing-card__period');
    expect(period?.textContent).toBe(unit);
    expect(container.querySelector('.cinder-pricing-card__price')?.textContent).toBe(price);
    // A margin sets the period off only where the price's own text has no space there.
    expect(period?.hasAttribute('data-cinder-separate')).toBe(separate);
  });

  test('a period given apart from the price is set off from it', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, price: '$15', period: '/month' },
    });
    const period = container.querySelector('.cinder-pricing-card__period');
    expect(period?.hasAttribute('data-cinder-separate')).toBe(true);
  });

  test('featured shows the default badge, marks the root and makes the CTA primary', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS, featured: true } });
    const root = container.querySelector('.cinder-pricing-card');
    expect(root?.hasAttribute('data-cinder-featured')).toBe(true);
    expect(
      container.querySelector('.cinder-pricing-card__heading-row .cinder-badge')?.textContent,
    ).toContain('Most popular');
    expect(container.querySelector('.cinder-pricing-card__footer button')?.className).toContain(
      'primary',
    );
  });

  test('a selected card’s action is secondary, even when the card is also featured', () => {
    const selected = render(PricingCard, { props: { ...BASE_PROPS, selected: true } });
    expect(
      selected.container.querySelector('.cinder-pricing-card__footer button')?.className,
    ).toContain('secondary');
    cleanup();
    const both = render(PricingCard, {
      props: { ...BASE_PROPS, selected: true, featured: true },
    });
    const className = both.container.querySelector(
      '.cinder-pricing-card__footer button',
    )?.className;
    expect(className).toContain('secondary');
    expect(className).not.toContain('primary');
  });

  test('featuredLabel replaces the badge text', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, featured: true, featuredLabel: 'Best value' },
    });
    expect(container.querySelector('.cinder-badge')?.textContent).toContain('Best value');
  });

  test('featured is independent of selected: it sets no aria-current', () => {
    const { container } = render(PricingCard, { props: { ...BASE_PROPS, featured: true } });
    const root = container.querySelector('.cinder-pricing-card');
    expect(root?.hasAttribute('aria-current')).toBe(false);
    expect(root?.hasAttribute('data-cinder-selected')).toBe(false);
  });

  test('a card that is both featured and selected shows the badge and the Selected flag', () => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, featured: true, selected: true },
    });
    const badges = [...container.querySelectorAll('.cinder-badge')];
    expect(badges.map((badge) => badge.textContent?.trim())).toEqual(['Most popular', 'Selected']);
  });
});

describe('PricingCard stylesheet contract', () => {
  const css = Bun.file(new URL('./pricing-card.css', import.meta.url)).text();

  test('the check mark is centred on the first line by the line height, at the shared size', async () => {
    const text = await css;
    expect(text).toMatch(
      /__mark :where\(svg\) \{[^}]*inline-size: var\(--cinder-space-5\);[^}]*margin-block-start: calc\(\(1lh - var\(--cinder-space-5\)\) \/ 2\);/,
    );
    expect(text).not.toContain('align-items: baseline');
  });

  test('the name is drawn at the size of a Card title', async () => {
    expect(await css).toMatch(
      /\.cinder-pricing-card__name \{[^}]*font-size: var\(--cinder-text-base\);/,
    );
  });

  test('cards in a Grid share header, body and footer rows so prices align across the row', async () => {
    const text = await css;
    expect(text).toMatch(
      /\.cinder-grid > \.cinder-pricing-card \{[^}]*grid-template-rows: subgrid;[^}]*\}/,
    );
    expect(text).toMatch(/\.cinder-pricing-card__price \{[^}]*margin-block-start: auto;/);
  });

  test('the card is never a size container, because containment turns its subgrid into a plain grid', async () => {
    const text = await css;
    const cardRule = /\n {2}\.cinder-pricing-card \{([^}]*)\}/.exec(text)?.[1] ?? '';
    expect(cardRule).not.toBe('');
    expect(cardRule).not.toContain('container-type');
    expect(text).toMatch(/\.cinder-pricing-card__header \{[^}]*container-type: inline-size;/);
  });
});

describe('PricingCard structure', () => {
  test('draws a hidden check mark beside each feature', () => {
    const { container } = render(PricingCard, { props: BASE_PROPS });
    const features = [...container.querySelectorAll('.cinder-pricing-card__feature')];
    expect(features.length).toBeGreaterThan(0);
    for (const feature of features) {
      expect(feature.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
    }
  });

  test.each([
    [undefined, 'H3'],
    [2, 'H2'],
    [6, 'H6'],
    [9, 'H3'],
  ])('draws the name as a heading for headingLevel %p', (headingLevel, tag) => {
    const { container } = render(PricingCard, {
      props: { ...BASE_PROPS, headingLevel: headingLevel as never },
    });
    expect(container.querySelector('.cinder-pricing-card__name')?.tagName).toBe(tag);
  });
});

describe('PricingCard with a formAction', () => {
  const props = {
    name: 'Pro',
    price: '$9/mo',
    features: ['Unlimited projects'],
    callToActionLabel: 'Choose Pro',
    formAction: { action: '/checkout', fields: { plan: 'pro', period: 'month' } },
  };

  const submit = (form: HTMLFormElement) => {
    const event = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    return event.defaultPrevented;
  };

  test('draws a form that posts its fields, with a submit button', () => {
    const { container } = render(PricingCard, { props });
    const form = container.querySelector('form')!;
    expect(form.getAttribute('method')).toBe('post');
    expect(form.getAttribute('action')).toBe('/checkout');
    expect(
      [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((input) => [
        input.name,
        input.value,
      ]),
    ).toEqual([
      ['plan', 'pro'],
      ['period', 'month'],
    ]);
    expect(form.querySelector('button')?.getAttribute('type')).toBe('submit');
    expect(container.querySelector('a')).toBeNull();
  });

  test('calls onPlanSelect on a press, beside the submission', async () => {
    const onPlanSelect = mock(() => {});
    const { container } = render(PricingCard, { props: { ...props, onPlanSelect } });
    await fireEvent.click(container.querySelector('button')!);
    expect(onPlanSelect).toHaveBeenCalledTimes(1);
  });

  test('lets the first submission through and stops a second, keeping the fields', async () => {
    const onPlanSelect = mock(() => {});
    const { container } = render(PricingCard, { props: { ...props, onPlanSelect } });
    const form = container.querySelector('form')!;
    const button = form.querySelector('button')!;
    await fireEvent.click(button);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(false);
    expect(form.querySelectorAll('input[type="hidden"]')).toHaveLength(2);
    expect(form.querySelector('[role="status"]')?.textContent).toBe('Submitting…');
    await fireEvent.click(button);
    expect(onPlanSelect).toHaveBeenCalledTimes(1);
    expect(submit(form)).toBe(true);
  });

  test('is usable again when the back button restores the page', async () => {
    const { container } = render(PricingCard, { props });
    const form = container.querySelector('form')!;
    expect(submit(form)).toBe(false);
    await fireEvent(window, Object.assign(new Event('pageshow'), { persisted: false }));
    expect(submit(form)).toBe(true);
    await fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    expect(form.querySelector('button')?.getAttribute('aria-busy')).not.toBe('true');
    expect(submit(form)).toBe(false);
  });

  test('replaces every default string', async () => {
    const { container } = render(PricingCard, {
      props: {
        ...props,
        featured: true,
        featuredLabel: 'Conseillé',
        selected: true,
        selectedLabel: 'Actuel',
        loadingStatus: 'Envoi…',
      },
    });
    await fireEvent.click(container.querySelector('button')!);
    for (const value of ['Conseillé', 'Actuel', 'Envoi…']) {
      expect(container.textContent).toContain(value);
    }
    for (const value of ['Most popular', 'Selected', 'Submitting']) {
      expect(container.textContent).not.toContain(value);
    }
  });
});
