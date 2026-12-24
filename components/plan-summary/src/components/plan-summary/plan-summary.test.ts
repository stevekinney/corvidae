/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: PlanSummary } = await import('./plan-summary.svelte');

afterEach(() => cleanup());

const PLAN = {
  name: 'Team',
  price: '$29 / month',
  status: 'active',
  date: '3 March 2027',
  features: ['Ten seats', 'Audit log', 'Ten seats'],
} as const;

const plan = (status: 'active' | 'ending' | 'payment-problem' | 'processing' | 'ended') => ({
  ...PLAN,
  features: [...PLAN.features],
  status,
});

describe('PlanSummary with a plan', () => {
  test('shows the name as a heading, the price and each feature once', () => {
    render(PlanSummary, { plan: plan('active'), headingLevel: 2 });
    expect(screen.getByRole('heading', { level: 2, name: 'Team' })).toBeDefined();
    expect(screen.getByText('$29 / month')).toBeDefined();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent?.trim())).toEqual([
      'Ten seats',
      'Audit log',
    ]);
  });

  test.each([
    ['active', 'Active', 'Renews on 3 March 2027.'],
    ['ending', 'Ending', 'Ends on 3 March 2027.'],
    [
      'payment-problem',
      'Payment problem',
      'Your last payment did not go through. Renews on 3 March 2027.',
    ],
    ['processing', 'Processing', 'We are confirming your payment.'],
    ['ended', 'Ended', 'Your plan has ended.'],
  ] as const)('names the %s status in text, in a status region', (status, word, sentence) => {
    render(PlanSummary, { plan: plan(status) });
    const region = screen.getByRole('status');
    expect(region.textContent).toContain(word);
    expect(region.textContent).toContain(sentence);
  });

  test('says nothing about a date it was not given', () => {
    const { date: _date, ...undated } = plan('active');
    render(PlanSummary, { plan: undated });
    expect(screen.getByRole('status').textContent).not.toContain('Renews');
    expect(screen.getByRole('status').textContent).toContain('Your plan is current.');
  });

  test('draws the manage button in a form that posts, only when there is a manageAction', () => {
    const without = render(PlanSummary, { plan: plan('active') });
    expect(without.container.querySelector('form')).toBeNull();
    cleanup();
    const { container } = render(PlanSummary, {
      plan: plan('active'),
      manageAction: { action: '/billing/portal', fields: { customer: 'ada' } },
    });
    const form = container.querySelector('form')!;
    expect(form.getAttribute('method')).toBe('post');
    expect(form.getAttribute('action')).toBe('/billing/portal');
    expect(form.querySelector('input[type="hidden"]')?.getAttribute('name')).toBe('customer');
    expect(screen.getByRole('button', { name: 'Manage plan' }).getAttribute('type')).toBe('submit');
  });

  test('keeps the first submission and ignores a second until the page comes back', async () => {
    const { container } = render(PlanSummary, {
      plan: plan('active'),
      manageAction: { action: '/billing/portal' },
    });
    const form = container.querySelector('form')!;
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

describe('PlanSummary with no plan', () => {
  test('is an empty state with no call to action unless one is passed', () => {
    const { container } = render(PlanSummary, {});
    expect(screen.getByRole('heading', { name: 'No plan' })).toBeDefined();
    expect(container.querySelector('a, button, form')).toBeNull();
  });

  test('draws a link call to action', () => {
    render(PlanSummary, { emptyCallToAction: { label: 'Choose a plan', href: '/pricing' } });
    expect(screen.getByRole('link', { name: 'Choose a plan' }).getAttribute('href')).toBe(
      '/pricing',
    );
  });

  test('draws a form call to action', () => {
    const { container } = render(PlanSummary, {
      emptyCallToAction: {
        label: 'Choose a plan',
        formAction: { action: '/checkout', fields: { plan: 'team' } },
      },
    });
    expect(container.querySelector('form')?.getAttribute('action')).toBe('/checkout');
    expect(container.querySelector('input[name="plan"]')?.getAttribute('value')).toBe('team');
    expect(screen.getByRole('button', { name: 'Choose a plan' }).getAttribute('type')).toBe(
      'submit',
    );
  });
});

describe('PlanSummary copy', () => {
  const DEFAULTS = [
    'Manage plan',
    'Active',
    'Ending',
    'Payment problem',
    'Processing',
    'Ended',
    'Renews',
    'Ends on',
    'current',
    'did not go through',
    'confirming',
    'has ended',
    'Included',
    'No plan',
    'not on a plan',
    'Submitting',
  ];
  const COPY = {
    manageLabel: 'Gérer',
    statusLabels: {
      active: 'Actif',
      ending: 'Bientôt fini',
      'payment-problem': 'Paiement refusé',
      processing: 'En cours',
      ended: 'Fini',
    },
    statusDescription: (status: string, date: string | undefined) => `${status} le ${date}`,
    featuresLabel: 'Compris',
    emptyTitle: 'Aucune formule',
    emptyDescription: 'Choisissez.',
    loadingStatus: 'Envoi…',
  };

  function expectNoDefaults(text: string) {
    for (const value of DEFAULTS) expect(text).not.toContain(value);
  }

  test.each(['active', 'ending', 'payment-problem', 'processing', 'ended'] as const)(
    'replaces every default with a %s plan',
    async (status) => {
      const { container } = render(PlanSummary, {
        ...COPY,
        plan: { name: 'Équipe', price: '29 €', status, date: '3 mars', features: ['Dix places'] },
        manageAction: { action: '/portail' },
      });
      await fireEvent.submit(container.querySelector('form')!);
      expect(container.textContent).toContain('Envoi…');
      expectNoDefaults(container.textContent ?? '');
    },
  );

  test('replaces every default of the empty state', () => {
    const { container } = render(PlanSummary, COPY);
    expectNoDefaults(container.textContent ?? '');
  });
});
