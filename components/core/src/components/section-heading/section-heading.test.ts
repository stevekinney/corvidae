/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { render, cleanup } = await import('@testing-library/svelte');

// Unmount renders between tests; shared document.body otherwise leaks activeElement/nodes.
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});
const { createRawSnippet } = await import('svelte');
const { default: SectionHeading } = await import('./section-heading.svelte');

describe('SectionHeading', () => {
  test('renders required title as h2 by default', () => {
    const { container } = render(SectionHeading, { props: { title: 'Section Title' } });
    const titleEl = container.querySelector('.cinder-section-heading__title');
    expect(titleEl).not.toBeNull();
    expect(titleEl?.tagName).toBe('H2');
    expect(titleEl?.textContent?.trim()).toBe('Section Title');
  });

  test('default level is 2 when level prop is omitted', () => {
    const { container } = render(SectionHeading, { props: { title: 'Default Level' } });
    const titleEl = container.querySelector('.cinder-section-heading__title');
    expect(titleEl?.tagName).toBe('H2');
  });

  test('level 2 renders h2 when explicitly provided', () => {
    const { container } = render(SectionHeading, { props: { title: 'Level 2', level: 2 } });
    const titleEl = container.querySelector('.cinder-section-heading__title');
    expect(titleEl?.tagName).toBe('H2');
  });

  test('level 3 renders h3', () => {
    const { container } = render(SectionHeading, { props: { title: 'Level 3', level: 3 } });
    const titleEl = container.querySelector('.cinder-section-heading__title');
    expect(titleEl?.tagName).toBe('H3');
  });

  test('level 4 renders h4', () => {
    const { container } = render(SectionHeading, { props: { title: 'Level 4', level: 4 } });
    const titleEl = container.querySelector('.cinder-section-heading__title');
    expect(titleEl?.tagName).toBe('H4');
  });

  test('renders description when provided', () => {
    const { container } = render(SectionHeading, {
      props: { title: 'Title', description: 'A helpful description.' },
    });
    const descEl = container.querySelector('.cinder-section-heading__description');
    expect(descEl).not.toBeNull();
    expect(descEl?.textContent?.trim()).toBe('A helpful description.');
  });

  test('does not render description element when description is omitted', () => {
    const { container } = render(SectionHeading, { props: { title: 'Title' } });
    expect(container.querySelector('.cinder-section-heading__description')).toBeNull();
  });

  test('hgroup is rendered when label snippet is provided', () => {
    const labelSnippet = createRawSnippet(() => ({
      render: () => `<span>Beta</span>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', label: labelSnippet },
    });

    const hgroup = container.querySelector('hgroup');
    expect(hgroup).not.toBeNull();

    const labelEl = container.querySelector('.cinder-section-heading__label');
    expect(labelEl?.tagName).toBe('P');

    // heading must be a direct child of hgroup
    const titleEl = hgroup?.querySelector('.cinder-section-heading__title');
    expect(titleEl).not.toBeNull();
    expect(titleEl?.parentElement?.tagName).toBe('HGROUP');
  });

  test('hgroup is not rendered when label snippet is omitted', () => {
    const { container } = render(SectionHeading, { props: { title: 'Title' } });
    expect(container.querySelector('hgroup')).toBeNull();
  });

  test('description renders outside hgroup when label and description are both provided', () => {
    const labelSnippet = createRawSnippet(() => ({
      render: () => `<span>Beta</span>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', description: 'Desc text', label: labelSnippet },
    });

    const hgroup = container.querySelector('hgroup');
    expect(hgroup).not.toBeNull();

    const descEl = container.querySelector('.cinder-section-heading__description');
    expect(descEl).not.toBeNull();
    expect(descEl?.textContent?.trim()).toBe('Desc text');

    // description must be outside (not a descendant of) the hgroup
    expect(hgroup?.contains(descEl)).toBe(false);
  });

  test('actions snippet renders inside __actions', () => {
    const actionsSnippet = createRawSnippet(() => ({
      render: () => `<button>Edit</button>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', actions: actionsSnippet },
    });

    const actionsEl = container.querySelector('.cinder-section-heading__actions');
    expect(actionsEl).not.toBeNull();
    expect(actionsEl?.querySelector('button')?.textContent).toBe('Edit');
  });

  test('tabs snippet renders inside __tabs', () => {
    const tabsSnippet = createRawSnippet(() => ({
      render: () => `<div role="tablist"><button role="tab">Tab 1</button></div>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', tabs: tabsSnippet },
    });

    const tabsEl = container.querySelector('.cinder-section-heading__tabs');
    expect(tabsEl).not.toBeNull();
    expect(tabsEl?.querySelector('[role="tablist"]')).not.toBeNull();
  });

  test('tabs-only: __tabs is always below __row (never inline)', () => {
    const tabsSnippet = createRawSnippet(() => ({
      render: () => `<div role="tablist"><button role="tab">Tab 1</button></div>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', tabs: tabsSnippet },
    });

    const root = container.querySelector('.cinder-section-heading');
    const row = root?.querySelector('.cinder-section-heading__row');
    const tabsEl = root?.querySelector('.cinder-section-heading__tabs');

    expect(row?.nextElementSibling).toBe(tabsEl);
  });

  test('variant attribute is set to actions-and-tabs when both are present', () => {
    const actionsSnippet = createRawSnippet(() => ({
      render: () => `<button>Edit</button>`,
      setup: () => {},
    }));
    const tabsSnippet = createRawSnippet(() => ({
      render: () => `<div role="tablist"></div>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', actions: actionsSnippet, tabs: tabsSnippet },
    });

    const root = container.querySelector('.cinder-section-heading');
    expect(root?.getAttribute('data-cinder-variant')).toBe('actions-and-tabs');

    const row = root?.querySelector('.cinder-section-heading__row');
    const tabsEl = root?.querySelector('.cinder-section-heading__tabs');
    expect(row?.nextElementSibling).toBe(tabsEl);
  });

  test('variant attribute is absent when only actions is present', () => {
    const actionsSnippet = createRawSnippet(() => ({
      render: () => `<button>Edit</button>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', actions: actionsSnippet },
    });

    const root = container.querySelector('.cinder-section-heading');
    expect(root?.getAttribute('data-cinder-variant')).toBeNull();
  });

  test('variant attribute is absent when only tabs is present', () => {
    const tabsSnippet = createRawSnippet(() => ({
      render: () => `<div role="tablist"></div>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', tabs: tabsSnippet },
    });

    const root = container.querySelector('.cinder-section-heading');
    expect(root?.getAttribute('data-cinder-variant')).toBeNull();
  });

  test('root element is always a div', () => {
    const actionsSnippet = createRawSnippet(() => ({
      render: () => `<button>Edit</button>`,
      setup: () => {},
    }));
    const tabsSnippet = createRawSnippet(() => ({
      render: () => `<div role="tablist"></div>`,
      setup: () => {},
    }));

    const { container } = render(SectionHeading, {
      props: { title: 'Title', actions: actionsSnippet, tabs: tabsSnippet },
    });

    expect(container.querySelector('.cinder-section-heading')?.tagName).toBe('DIV');
  });

  test('rendering multiple section headings does not create header landmarks', () => {
    const firstTarget = document.createElement('div');
    const secondTarget = document.createElement('div');
    document.body.append(firstTarget, secondTarget);

    render(SectionHeading, {
      target: firstTarget,
      props: { title: 'First section' },
    });
    render(SectionHeading, {
      target: secondTarget,
      props: { title: 'Second section' },
    });

    expect(firstTarget.querySelectorAll('.cinder-section-heading')).toHaveLength(1);
    expect(secondTarget.querySelectorAll('.cinder-section-heading')).toHaveLength(1);
    expect(firstTarget.querySelectorAll('header')).toHaveLength(0);
    expect(secondTarget.querySelectorAll('header')).toHaveLength(0);
  });

  test('class prop merges onto root element', () => {
    const { container } = render(SectionHeading, {
      props: { title: 'Title', class: 'my-custom' },
    });

    const root = container.querySelector('.cinder-section-heading');
    expect(root?.classList.contains('my-custom')).toBe(true);
    expect(root?.classList.contains('cinder-section-heading')).toBe(true);
  });
});

describe('SectionHeading badge', () => {
  const textSnippet = (text: string) =>
    createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));

  test('renders a Badge inside the heading so it is part of the heading name', () => {
    const { container, getByRole } = render(SectionHeading, {
      props: { title: 'Seats', badge: '10/20 seats' },
    });
    const heading = container.querySelector('.cinder-section-heading__title');
    expect(heading?.querySelector('.cinder-badge')?.textContent?.trim()).toBe('10/20 seats');
    expect(heading?.hasAttribute('data-cinder-has-badge')).toBe(true);
    expect(heading?.textContent).toContain('Seats');
    expect(heading?.textContent).toContain('10/20 seats');
    expect(getByRole('heading', { name: /Seats\s+10\/20 seats/ })).toBe(heading as HTMLElement);
  });

  test('no badge, an empty badge and a blank badge render the heading as they did', () => {
    for (const withLabel of [false, true]) {
      const base = withLabel
        ? { title: 'Seats', label: textSnippet('Eyebrow') }
        : { title: 'Seats' };
      const bare = render(SectionHeading, { props: base });
      const expected = bare.container.innerHTML;
      cleanup();
      for (const badge of ['', '   ']) {
        const { container } = render(SectionHeading, { props: { ...base, badge } });
        expect(container.innerHTML).toBe(expected);
        expect(container.querySelector('.cinder-badge')).toBeNull();
        expect(container.querySelector('[data-cinder-has-badge]')).toBeNull();
        cleanup();
      }
    }
  });

  test('keeps the heading tag for levels 1 to 4', () => {
    for (const level of [1, 2, 3, 4] as const) {
      const { container } = render(SectionHeading, {
        props: { title: 'Seats', badge: '10/20 seats', level },
      });
      const heading = container.querySelector('.cinder-section-heading__title');
      expect(heading?.tagName).toBe(`H${level}`);
      expect(heading?.querySelector('.cinder-badge')).not.toBeNull();
      cleanup();
    }
  });

  test('puts the badge in the heading of the label arm too', () => {
    const { container } = render(SectionHeading, {
      props: { title: 'Seats', badge: '10/20 seats', label: textSnippet('Workspace') },
    });
    expect(
      container.querySelector('hgroup > .cinder-section-heading__title .cinder-badge'),
    ).not.toBeNull();
  });

  test('keeps the actions and tabs structure with a badge', () => {
    const { container } = render(SectionHeading, {
      props: {
        title: 'Seats',
        badge: '10/20 seats',
        label: textSnippet('Workspace'),
        actions: textSnippet('Invite'),
        tabs: textSnippet('Tabs'),
      },
    });
    const root = container.querySelector('.cinder-section-heading');
    expect(root?.getAttribute('data-cinder-variant')).toBe('actions-and-tabs');
    expect(root?.querySelector('.cinder-section-heading__actions')?.textContent).toContain(
      'Invite',
    );
    expect(root?.querySelector('.cinder-section-heading__tabs')?.textContent).toContain('Tabs');
    expect(root?.querySelector('hgroup .cinder-section-heading__label')).not.toBeNull();
  });
});

describe('SectionHeading title scale', () => {
  test('a level-two title is a full step above a level-three title', async () => {
    const css = await Bun.file(new URL('./section-heading.css', import.meta.url)).text();
    expect(css).toMatch(/\.cinder-section-heading__title \{\s*font-size: var\(--cinder-text-xl\);/);
    expect(css).toMatch(
      /h3\.cinder-section-heading__title \{\s*font-size: var\(--cinder-text-base\);/,
    );
  });
});
