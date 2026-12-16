/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: JobListing } = await import('./job-listing.svelte');

afterEach(() => cleanup());

const ITEMS = [
  {
    id: 'engineer',
    title: 'Staff engineer',
    href: '/careers/engineer',
    department: 'Engineering',
    location: 'Remote',
    employmentType: 'Full time',
    description: 'Build the compiler.',
  },
  {
    id: 'designer',
    title: 'Product designer',
    href: '/careers/designer',
    department: 'Design',
  },
  {
    id: 'frontend',
    title: 'Frontend engineer',
    href: '/careers/frontend',
    department: 'Engineering',
    location: 'London',
  },
  { id: 'general', title: 'Open application', href: '/careers/general' },
];

/** The element matching `selector`, failing the test when it is missing. */
function required(container: ParentNode, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`Expected ${selector}`);
  return element;
}

describe('JobListing', () => {
  test('is a list with one item per job, each with exactly one link to its page', () => {
    const { container } = render(JobListing, { items: ITEMS });
    const rows = container.querySelectorAll('.cinder-job-listing__list > li');
    expect(rows).toHaveLength(ITEMS.length);
    for (const [index, row] of [...rows].entries()) {
      const links = row.querySelectorAll('a');
      expect(links).toHaveLength(1);
      expect(links[0]?.getAttribute('href')).toBe(ITEMS[index]?.href);
      expect(links[0]?.textContent).toBe(ITEMS[index]?.title);
      expect(links[0]?.closest('h3')).not.toBeNull();
    }
  });

  test('headingLevel sets the title level, and an untyped value outside 2 to 6 falls back to h3', () => {
    const two = render(JobListing, { items: ITEMS, headingLevel: 2 });
    expect(two.container.querySelectorAll('h2')).toHaveLength(ITEMS.length);
    two.unmount();
    for (const headingLevel of [1, 9]) {
      const { container, unmount } = render(JobListing, {
        items: ITEMS,
        headingLevel: headingLevel as never,
      });
      expect(container.querySelectorAll('h3')).toHaveLength(ITEMS.length);
      expect(container.querySelector('h1')).toBeNull();
      expect(container.querySelector('h9')).toBeNull();
      unmount();
    }
  });

  test('shows the department badge ungrouped, only when the job has one', () => {
    const { container } = render(JobListing, { items: ITEMS });
    const rows = [...container.querySelectorAll('.cinder-job-listing__item')];
    expect(rows[0]?.querySelector('.cinder-badge')?.textContent?.trim()).toBe('Engineering');
    expect(rows[3]?.querySelector('.cinder-badge')).toBeNull();
  });

  test('renders the description and meta only for present fields, with decorative icons', () => {
    const { container } = render(JobListing, { items: ITEMS });
    const rows = [...container.querySelectorAll('.cinder-job-listing__item')];
    expect(rows[0]?.querySelector('.cinder-job-listing__description')?.textContent).toBe(
      'Build the compiler.',
    );
    const meta = rows[0]?.querySelectorAll('.cinder-job-listing__meta > li');
    expect(meta).toHaveLength(2);
    expect(meta?.[0]?.textContent?.trim()).toBe('Remote');
    expect(meta?.[1]?.textContent?.trim()).toBe('Full time');
    for (const icon of rows[0]?.querySelectorAll('.cinder-job-listing__meta svg') ?? []) {
      expect(icon.getAttribute('aria-hidden')).toBe('true');
    }
    expect(rows[1]?.querySelector('.cinder-job-listing__description')).toBeNull();
    expect(rows[1]?.querySelector('.cinder-job-listing__meta')).toBeNull();
    expect(rows[2]?.querySelectorAll('.cinder-job-listing__meta > li')).toHaveLength(1);
  });

  test('groupBy department makes a section per department in first-seen order', () => {
    const { container } = render(JobListing, { items: ITEMS, groupBy: 'department' });
    const groups = [...container.querySelectorAll('section')];
    expect(groups.map((group) => group.querySelector('h3')?.textContent?.trim())).toEqual([
      'Engineering',
      'Design',
      'Other',
    ]);
    // Titles sit one level deeper, beneath their own department.
    expect(
      [...(groups[0]?.querySelectorAll('h4') ?? [])].map((heading) => heading.textContent?.trim()),
    ).toEqual(['Staff engineer', 'Frontend engineer']);
    expect(groups[1]?.querySelectorAll('h4')).toHaveLength(1);
    expect(groups[2]?.querySelector('h4')?.textContent?.trim()).toBe('Open application');
    // Each group is labelled by its heading, and the badge is left out.
    for (const group of groups) {
      const heading = required(group, 'h3');
      expect(group.getAttribute('aria-labelledby')).toBe(heading.id);
    }
    expect(container.querySelector('.cinder-badge')).toBeNull();
  });

  test('a real department named Other does not collide with the group for jobs without one', () => {
    const items = [
      { id: 'a', title: 'Fixer', href: '/a', department: 'Other' },
      { id: 'b', title: 'General', href: '/b' },
    ];
    const { container } = render(JobListing, { items, groupBy: 'department' });
    const groups = [...container.querySelectorAll('section')];
    expect(groups.map((group) => group.querySelector('h3')?.textContent?.trim())).toEqual([
      'Other',
      'Other',
    ]);
    expect(new Set(groups.map((group) => group.getAttribute('aria-labelledby'))).size).toBe(2);
  });

  test('grouped titles are capped at h6', () => {
    const { container } = render(JobListing, {
      items: ITEMS,
      groupBy: 'department',
      headingLevel: 6,
    });
    expect(container.querySelectorAll('h6')).toHaveLength(3 + 4);
    expect(container.querySelector('h7')).toBeNull();
  });

  test('no jobs renders the empty message and no list', () => {
    const fallback = render(JobListing, { items: [] });
    expect(required(fallback.container, '.cinder-job-listing__empty').textContent).toBe(
      'No open positions right now.',
    );
    expect(fallback.container.querySelector('ul')).toBeNull();
    fallback.unmount();
    const custom = render(JobListing, { items: [], emptyMessage: 'Nothing in Design.' });
    expect(required(custom.container, '.cinder-job-listing__empty').textContent).toBe(
      'Nothing in Design.',
    );
  });

  test('a duplicate id keeps the first job and warns', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { container } = render(JobListing, {
        items: [
          { id: 'a', title: 'First', href: '#1' },
          { id: 'a', title: 'Second', href: '#2' },
        ],
      });
      const links = container.querySelectorAll('a');
      expect(links).toHaveLength(1);
      expect(links[0]?.textContent).toBe('First');
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test('forwards rest attributes and class to the root', () => {
    const { container } = render(JobListing, {
      items: ITEMS,
      class: 'custom',
      'data-testid': 'jobs',
    });
    const root = required(container, '[data-testid="jobs"]');
    expect(root.classList.contains('cinder-job-listing')).toBe(true);
    expect(root.classList.contains('custom')).toBe(true);
  });

  test('every row ends in a decorative chevron and the group heading shares the rows inset', () => {
    const { container } = render(JobListing, { items: ITEMS, groupBy: 'department' });
    const rows = [...container.querySelectorAll('.cinder-job-listing__item')];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.querySelector('.cinder-job-listing__chevron')?.getAttribute('aria-hidden')).toBe(
        'true',
      );
    }
    const css = readFileSync(new URL('./job-listing.css', import.meta.url), 'utf8');
    expect(css).toMatch(
      /\.cinder-job-listing__department \{[^}]*padding-inline: var\(--cinder-space-4\)/,
    );
    expect(css).not.toContain('@container');
  });
});
