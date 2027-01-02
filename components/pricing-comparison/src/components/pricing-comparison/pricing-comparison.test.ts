/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: PricingComparison } = await import('./pricing-comparison.svelte');

afterEach(() => cleanup());

const TIERS = [
  {
    id: 'starter',
    name: 'Starter',
    price: '$0',
    period: '/month',
    description: 'For trying things out.',
    callToAction: { label: 'Start free', href: '/start' },
  },
  {
    id: 'team',
    name: 'Team',
    price: '$29',
    callToAction: { label: 'Start a trial', href: '/trial' },
    featured: true,
  },
  { id: 'business', name: 'Business', price: '$99' },
];

const GROUPS = [
  {
    id: 'core',
    label: 'Core',
    features: [
      {
        id: 'projects',
        label: 'Projects',
        values: { starter: '3', team: 'Unlimited', business: 'Unlimited' },
      },
      {
        id: 'previews',
        label: 'Previews',
        description: 'A URL per branch.',
        values: { starter: false, team: true },
      },
    ],
  },
  {
    id: 'security',
    label: 'Security',
    features: [{ id: 'sso', label: 'Single sign-on', values: { business: true } }],
  },
];

const CAPTION = 'Feature comparison of three plans';
const PROPS = { caption: CAPTION, tiers: TIERS, groups: GROUPS };

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

/** Each plan's header cells, one from every row of the table header, gathered into one element. */
function planColumns(container: ParentNode): HTMLElement[] {
  const rows = [...container.querySelectorAll('thead > tr')].map((row) => [
    ...row.querySelectorAll(':scope > :not(.cinder-pricing-comparison__corner)'),
  ]);
  return rows[0]!.map((_, index) => {
    const column = document.createElement('div');
    column.append(...rows.map((row) => row[index]!.cloneNode(true)));
    return column;
  });
}

describe('PricingComparison table', () => {
  test('is a table named by its caption, with the caption hidden unless asked for', () => {
    const { container } = render(PricingComparison, PROPS);
    const table = required(container, 'table');
    expect(table.querySelector('caption')?.textContent).toBe(CAPTION);
    expect(table.querySelector('caption')?.hasAttribute('data-cinder-visible')).toBe(false);
    cleanup();
    const visible = render(PricingComparison, { ...PROPS, captionVisible: true });
    expect(visible.container.querySelector('caption')?.hasAttribute('data-cinder-visible')).toBe(
      true,
    );
  });

  test('has a column header per tier, a corner cell, and a colgroup row per group', () => {
    const { container } = render(PricingComparison, PROPS);
    const table = required(container, 'table');
    // A plan has two column headers, its name and its price; the rows below them are cells.
    expect(table.querySelectorAll('thead th[scope="col"]')).toHaveLength(6);
    expect(required(table, 'thead td.cinder-pricing-comparison__corner')).toBeDefined();
    expect(table.querySelectorAll('thead > tr')).toHaveLength(4);
    expect(required(table, 'thead td[rowspan]').getAttribute('rowspan')).toBe('4');
    const bodies = table.querySelectorAll('tbody');
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      const header = required(body, 'tr:first-child > th[scope="colgroup"]');
      expect(header.getAttribute('colspan')).toBe('4');
    }
  });

  test('gives each feature a row header with its description only when given', () => {
    const { container } = render(PricingComparison, PROPS);
    const rows = [...container.querySelectorAll('table th[scope="row"]')];
    expect(
      rows.map((row) => row.querySelector('.cinder-pricing-comparison__label')?.textContent),
    ).toEqual(['Projects', 'Previews', 'Single sign-on']);
    expect(rows[0]?.querySelector('.cinder-pricing-comparison__feature-description')).toBeNull();
    expect(
      rows[1]?.querySelector('.cinder-pricing-comparison__feature-description')?.textContent,
    ).toBe('A URL per branch.');
  });

  test('shows booleans as hidden text with a decorative icon and strings as plain text', () => {
    const { container } = render(PricingComparison, PROPS);
    const rows = container.querySelectorAll('tbody tr:not(.cinder-pricing-comparison__group-row)');
    const projects = rows[0]!.querySelectorAll('td');
    expect(projects[0]?.textContent?.trim()).toBe('3');
    expect(projects[0]?.querySelector('svg')).toBeNull();
    const previews = rows[1]!.querySelectorAll('td');
    expect(previews[0]?.textContent?.trim()).toBe('Not included');
    expect(previews[1]?.textContent?.trim()).toBe('Included');
    expect(previews[1]?.querySelector('.cinder-sr-only')).not.toBeNull();
    expect(previews[1]?.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
    // The tier missing from `values` is not included.
    expect(previews[2]?.textContent?.trim()).toBe('Not included');
  });

  test('lets the included and not-included text be overridden', () => {
    const { container } = render(PricingComparison, {
      ...PROPS,
      includedLabel: 'Yes',
      notIncludedLabel: 'No',
    });
    const cells = [...container.querySelectorAll('tbody td')].map((cell) =>
      cell.textContent?.trim(),
    );
    expect(cells).toContain('Yes');
    expect(cells).toContain('No');
    expect(cells).not.toContain('Included');
  });

  test('draws each tier header from its fields only', () => {
    const { container } = render(PricingComparison, PROPS);
    const [starter, team, business] = planColumns(container);
    expect(starter?.textContent).toContain('Starter');
    expect(starter?.querySelector('.cinder-pricing-comparison__period')?.textContent).toBe(
      '/month',
    );
    expect(starter?.textContent).toContain('For trying things out.');
    expect(team?.querySelector('.cinder-pricing-comparison__period')).toBeNull();
    expect(team?.querySelector('.cinder-pricing-comparison__tier-description')).toBeNull();
    expect(starter?.querySelector('a')?.getAttribute('href')).toBe('/start');
    expect(starter?.querySelector('a')?.textContent?.trim()).toBe('Start free');
    expect(business?.querySelector('a')).toBeNull();
  });

  test('marks the featured tier with a labelled badge and a primary action', () => {
    const { container } = render(PricingComparison, PROPS);
    const [starter, team] = planColumns(container);
    // Every header cell of the featured plan's column takes the tint, and no other plan's does.
    expect(team?.querySelectorAll(':scope > [data-cinder-featured]')).toHaveLength(
      team!.children.length,
    );
    expect(team?.textContent).toContain('Most popular');
    expect(starter?.querySelector('[data-cinder-featured]')).toBeNull();
    expect(starter?.textContent).not.toContain('Most popular');
    expect(team?.querySelector('a')?.className).toContain('primary');
    expect(starter?.querySelector('a')?.className).toContain('secondary');
    cleanup();
    const renamed = render(PricingComparison, { ...PROPS, featuredLabel: 'Best value' });
    expect(renamed.container.querySelector('thead')?.textContent).toContain('Best value');
  });

  test('has the call-to-action links as the only tab stops, in tier order', () => {
    const { container } = render(PricingComparison, PROPS);
    // happy-dom has no tab navigation, so read the tab order from the document: the focusable
    // elements of the table in source order, none taken out of it with a negative tabindex.
    const stops = [
      ...container.querySelectorAll('.cinder-pricing-comparison__table :is(a, button, [tabindex])'),
    ];
    expect(stops.map((stop) => stop.getAttribute('href'))).toEqual(['/start', '/trial']);
    expect(stops.every((stop) => stop.getAttribute('tabindex') !== '-1')).toBe(true);
  });
});

describe('PricingComparison stacked layout', () => {
  test('places feature labels before their values and inclusion marks', () => {
    const { container } = render(PricingComparison, PROPS);
    const rows = container.querySelectorAll(
      '.cinder-pricing-comparison__stacked section:first-child li',
    );
    expect(rows[0]?.firstElementChild?.textContent).toContain('Projects');
    expect(rows[0]?.lastElementChild?.textContent?.trim()).toBe('3');
    expect(rows[1]?.firstElementChild?.textContent).toContain('Previews');
    expect(rows[1]?.lastElementChild?.textContent?.trim()).toBe('Not included');
    expect(rows[1]?.lastElementChild?.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
  });
  test('is a group named by the caption, beside the table under one root', () => {
    const { container } = render(PricingComparison, PROPS);
    const root = required(container, '.cinder-pricing-comparison');
    const table = required(root, '.cinder-pricing-comparison__table');
    const stacked = required(root, '.cinder-pricing-comparison__stacked');
    expect(table.parentElement).toBe(root);
    expect(stacked.parentElement).toBe(root);
    expect(stacked.getAttribute('role')).toBe('group');
    expect(stacked.getAttribute('aria-label')).toBe(CAPTION);
  });

  test('has a section per tier labelled by a level-three heading', () => {
    const { container } = render(PricingComparison, PROPS);
    const sections = container.querySelectorAll('.cinder-pricing-comparison__stacked > section');
    expect(sections).toHaveLength(3);
    for (const [index, section] of [...sections].entries()) {
      const heading = required(section, 'h3');
      expect(section.getAttribute('aria-labelledby')).toBe(heading.id);
      expect(heading.textContent?.trim()).toBe(TIERS[index]!.name);
    }
  });

  test('lists every feature in every plan, marking absent ones, and drops empty groups', () => {
    const { container } = render(PricingComparison, PROPS);
    const [starter, team, business] = [
      ...container.querySelectorAll('.cinder-pricing-comparison__stacked > section'),
    ];
    const items = (section: Element | undefined) =>
      [...(section?.querySelectorAll('li') ?? [])].map((item) => item.textContent?.trim());
    const everyFeature = (section: Element | undefined) => items(section).length;
    expect(everyFeature(starter)).toBe(everyFeature(team));
    expect(everyFeature(team)).toBe(everyFeature(business));
    expect(items(starter)).toContain('Projects: 3');
    expect(items(starter)).toContain('Previews: Not included');
    expect(items(team)).toContain('Previews: Included');
    expect(items(team)).toContain('Single sign-on: Not included');
    expect(items(business)).toContain('Single sign-on: Included');
    // A quantity is text, not a tick; an absent feature carries the minus mark.
    const projects = [...(starter?.querySelectorAll('li') ?? [])].find((item) =>
      item.textContent?.includes('Projects'),
    );
    expect(projects?.querySelector('.cinder-pricing-comparison__mark')).toBeNull();
    expect(
      starter?.querySelectorAll('.cinder-pricing-comparison__mark[data-cinder-excluded]').length,
    ).toBeGreaterThan(0);
    expect(starter?.querySelectorAll('[role="group"]')).toHaveLength(2);
  });

  test('gives no header row to a part that no plan has', () => {
    const tiers = PROPS.tiers.map(({ id, name, price }) => ({ id, name, price }));
    const { container } = render(PricingComparison, { ...PROPS, tiers });
    expect(container.querySelectorAll('thead > tr')).toHaveLength(2);
    expect(required(container, 'thead td[rowspan]').getAttribute('rowspan')).toBe('2');
  });

  test('has the call to action and the featured badge in the featured section', () => {
    const { container } = render(PricingComparison, PROPS);
    const team = container.querySelectorAll('.cinder-pricing-comparison__stacked > section')[1];
    expect(team?.querySelector('a')?.getAttribute('href')).toBe('/trial');
    expect(team?.textContent).toContain('Most popular');
  });

  test('honours headingLevel and falls back to three for an untyped value', () => {
    const { container } = render(PricingComparison, { ...PROPS, headingLevel: 2 });
    expect(container.querySelectorAll('.cinder-pricing-comparison__stacked h2')).toHaveLength(3);
    cleanup();
    const untyped = render(
      PricingComparison,
      JSON.parse(
        `{"caption":"c","tiers":[{"id":"a","name":"A","price":"$1"}],"groups":[],"headingLevel":7}`,
      ),
    );
    expect(untyped.container.querySelectorAll('h3')).toHaveLength(1);
    expect(untyped.container.querySelector('h7')).toBeNull();
  });
});

describe('PricingComparison untyped input', () => {
  test('keeps the first of a repeated tier id and warns once', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = render(
      PricingComparison,
      JSON.parse(
        `{"caption":"c","tiers":[{"id":"a","name":"First","price":"$1"},{"id":"a","name":"Second","price":"$2"}],"groups":[]}`,
      ),
    );
    expect(planColumns(container)).toHaveLength(1);
    expect(container.textContent).toContain('First');
    expect(container.textContent).not.toContain('Second');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test('keeps the first of a repeated group id and of a repeated feature id', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = render(
      PricingComparison,
      JSON.parse(
        `{"caption":"c","tiers":[{"id":"a","name":"A","price":"$1"}],"groups":[
          {"id":"g","label":"One","features":[{"id":"f","label":"Kept","values":{"a":true}},{"id":"f","label":"Dropped","values":{"a":true}}]},
          {"id":"g","label":"Two","features":[{"id":"x","label":"Other","values":{}}]}]}`,
      ),
    );
    expect(container.querySelectorAll('tbody')).toHaveLength(1);
    expect(container.querySelector('tbody')?.textContent).toContain('Kept');
    expect(container.querySelector('tbody')?.textContent).not.toContain('Dropped');
    expect(container.textContent).not.toContain('Other');
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  test('keeps only the first featured tier', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container } = render(
      PricingComparison,
      JSON.parse(
        `{"caption":"c","tiers":[{"id":"a","name":"A","price":"$1","featured":true},{"id":"b","name":"B","price":"$2","featured":true}],"groups":[]}`,
      ),
    );
    expect(
      container.querySelectorAll('thead > tr:first-child > th[data-cinder-featured]'),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll(
        '.cinder-pricing-comparison__stacked > section[data-cinder-featured]',
      ),
    ).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test('draws nothing with no tiers, and drops a group with no features', () => {
    const empty = render(PricingComparison, { caption: 'c', tiers: [], groups: GROUPS });
    expect(empty.container.querySelector('.cinder-pricing-comparison')).toBeNull();
    cleanup();
    const { container } = render(PricingComparison, {
      caption: 'c',
      tiers: TIERS,
      groups: [{ id: 'empty', label: 'Nothing here', features: [] }, ...GROUPS],
    });
    expect(container.textContent).not.toContain('Nothing here');
    expect(container.querySelectorAll('tbody')).toHaveLength(2);
  });

  test('passes class and rest attributes to the root', () => {
    render(PricingComparison, { ...PROPS, class: 'mine', 'data-testid': 'root' });
    const root = screen.getByTestId('root');
    expect(root.className).toContain('cinder-pricing-comparison');
    expect(root.className).toContain('mine');
  });
});

describe('PricingComparison layout rules', () => {
  const css = readFileSync(new URL('./pricing-comparison.css', import.meta.url), 'utf8');

  test('the root tells the table how many plans it holds, so two plans are not stretched wide', () => {
    const { container } = render(PricingComparison, PROPS);
    const root = container.querySelector<HTMLElement>('.cinder-pricing-comparison');
    expect(root?.style.getPropertyValue('--_cinder-pricing-comparison-plans')).toBe('3');
    expect(css).toMatch(
      /inline-size:\s*min\(100%,\s*calc\(14rem \+ var\(--_cinder-pricing-comparison-plans/,
    );
  });

  test('a capped table is centred under the centred heading, never pinned to one edge', () => {
    expect(css).toMatch(/__table\s*\{[^}]*margin-inline:\s*auto/s);
  });

  test('the featured badge is a solid fill and the column tint follows the theme-tuned accent wash', () => {
    expect(css).toMatch(
      /__featured-badge\[data-cinder-variant='accent'\]\s*\{[^}]*background:\s*var\(--cinder-accent-solid\)/s,
    );
    // The soft accent background is stronger in dark than in light; layered over the canvas it stays
    // opaque, so a sticky header cell never shows body rows through it.
    expect(css).toMatch(
      /--_cinder-pricing-comparison-tint:\s*linear-gradient\(\s*var\(--cinder-accent-soft-background\),\s*var\(--cinder-accent-soft-background\)\s*\),\s*var\(--cinder-surface-canvas\)/,
    );
  });

  test('a stacked plan action spans a narrow card and takes its own width on a wide one', () => {
    expect(css).toMatch(/__tier-header\s*>\s*:is\(a, button\)\s*\{[^}]*justify-self:\s*stretch/);
    expect(css).toMatch(
      /__tier\s*\{[^}]*container:\s*cinder-pricing-comparison-tier \/ inline-size/,
    );
    expect(css).toMatch(/@container cinder-pricing-comparison-tier \(width >= 30rem\)/);
  });

  test('no rule makes one kind of action taller than the other', () => {
    expect(css).not.toContain('--cinder-touch-target-min');
  });

  test('a plan without an action keeps its column in the action row', () => {
    const tiers = PROPS.tiers.map((tier, index) => {
      if (index > 0) return tier;
      const { callToAction: _callToAction, ...rest } = tier;
      return rest;
    });
    const { container } = render(PricingComparison, { ...PROPS, tiers });
    expect(required(container, 'thead > tr:last-child').children).toHaveLength(3);
  });
});

describe('PricingComparison plan tagline', () => {
  test('balances its lines so no word stands alone on the last one', async () => {
    const css = await Bun.file(new URL('./pricing-comparison.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-pricing-comparison__tier-description\s*\{[^}]*text-wrap:\s*balance/,
    );
  });
});

describe('PricingComparison with a formAction', () => {
  const tiers = [
    {
      id: 'team',
      name: 'Team',
      price: '$29',
      callToAction: {
        label: 'Choose Team',
        formAction: { action: '/checkout', fields: { plan: 'team' } },
      },
    },
    {
      id: 'business',
      name: 'Business',
      price: '$99',
      callToAction: { label: 'Talk to us', href: '/contact' },
    },
  ];

  test('draws a posting form in the table and in the stacked layout', () => {
    const { container } = render(PricingComparison, { ...PROPS, tiers });
    for (const layout of ['thead', '.cinder-pricing-comparison__stacked']) {
      const forms = [...required(container, layout).querySelectorAll('form')];
      expect(forms).toHaveLength(1);
      expect(forms[0]!.getAttribute('method')).toBe('post');
      expect(forms[0]!.getAttribute('action')).toBe('/checkout');
      expect(forms[0]!.querySelector('input[name="plan"]')?.getAttribute('value')).toBe('team');
      expect(forms[0]!.querySelector('button')?.getAttribute('type')).toBe('submit');
      expect(required(container, layout).querySelector('a')?.getAttribute('href')).toBe('/contact');
    }
  });

  test('replaces every default visible string', async () => {
    const { container } = render(PricingComparison, {
      ...PROPS,
      tiers: [{ ...tiers[0]!, featured: true }, tiers[1]!],
      featuredLabel: 'Conseillé',
      includedLabel: 'Compris',
      notIncludedLabel: 'Absent',
      loadingStatus: 'Envoi…',
      featuresLabel: 'Fonctions',
    });
    await fireEvent.submit(required(container, 'thead form'));
    for (const value of ['Conseillé', 'Compris', 'Absent', 'Envoi…', 'Fonctions']) {
      expect(container.textContent).toContain(value);
    }
    for (const value of ['Most popular', 'Included', 'Not included', 'Submitting', 'Features']) {
      expect(container.textContent).not.toContain(value);
    }
  });

  test('refuses another plan while one is being sent, leaving its button focusable', async () => {
    const two = [
      tiers[0]!,
      {
        ...tiers[1]!,
        callToAction: { label: 'Choose Business', formAction: { action: '/checkout' } },
      },
    ];
    const { container } = render(PricingComparison, { ...PROPS, tiers: two });
    const [team, business] = [...required(container, 'thead').querySelectorAll('form')];
    const submit = (form: HTMLFormElement) => {
      const event = new Event('submit', { bubbles: true, cancelable: true });
      form.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(submit(team!)).toBe(false);
    expect(submit(business!)).toBe(true);
    expect(submit(team!)).toBe(true);
    await Promise.resolve();
    const other = business!.querySelector('button')!;
    expect(other.getAttribute('aria-disabled')).toBe('true');
    expect(other.getAttribute('aria-busy')).not.toBe('true');
    expect(other.disabled).toBe(false);
    expect(team!.querySelector('button')?.getAttribute('aria-busy')).toBe('true');
    expect(team!.querySelector('button')?.hasAttribute('aria-disabled')).toBe(false);
  });

  test('stops a second submission of the same plan, until the back button restores the page', async () => {
    const { container } = render(PricingComparison, { ...PROPS, tiers });
    const form = required(container, 'thead form');
    const submit = () => {
      const event = new Event('submit', { bubbles: true, cancelable: true });
      form.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(submit()).toBe(false);
    expect(submit()).toBe(true);
    await fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    expect(submit()).toBe(false);
  });
});
