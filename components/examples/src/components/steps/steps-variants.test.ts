/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import type { StepItem, StepItemState } from '@lostgradient/steps/components/steps/steps.types.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: Steps } = await import('@lostgradient/steps/components/steps/steps.svelte');

const stepsCss = await Bun.file(
  new URL('../../../../steps/src/components/steps/steps.css', import.meta.url),
).text();

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** A stand-in action that records the state the step passed in. */
const stateAction = createRawSnippet<[string]>((state) => ({
  render: () => `<button type="button" data-testid="action">${state()}</button>`,
}));

const checklistSteps = [
  {
    id: 'provider',
    label: 'Connect a provider',
    description: 'Agents need a model provider before they can answer.',
    action: stateAction,
  },
  {
    id: 'agent',
    label: 'Create an agent, or start from Assistant',
    description: 'Assistant works now; other agents need a provider.',
    action: stateAction,
  },
  {
    id: 'hello',
    label: 'Say hello',
    description: 'Send a first message to see a chat run end to end.',
    action: stateAction,
  },
];

function itemsOf(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('.cinder-steps__item')];
}

describe('Steps checklist variant on a narrow container', () => {
  // COR-2329: full-width buttons, one per line, read as page-wide pills on a phone.
  test('drops the actions under the text as a wrapping row, each button at its own width', () => {
    const narrow = stepsCss.slice(stepsCss.indexOf('@container cinder-steps (max-width: 28rem)'));
    const rule =
      /\[data-cinder-variant='checklist'\] \.cinder-steps__action \{([^}]*)\}/.exec(narrow)?.[1] ??
      '';
    expect(rule).toContain('flex-basis: 100%;');
    expect(rule).toContain('flex-flow: row wrap;');
    expect(rule).toContain('justify-content: flex-start;');
    expect(rule).not.toContain('flex-direction: column');
    expect(rule).not.toContain('align-items: stretch');
  });
});

describe('Steps checklist variant', () => {
  test('is a section named by its heading, with a "N of M done" counter', () => {
    const { container } = render(Steps, {
      steps: checklistSteps,
      variant: 'checklist',
      heading: 'Get started',
    });
    const root = container.querySelector('.cinder-steps');
    expect(root?.tagName).toBe('SECTION');
    expect(root?.getAttribute('data-cinder-variant')).toBe('checklist');
    expect(root?.hasAttribute('data-cinder-orientation')).toBe(false);
    const heading = container.querySelector('.cinder-steps__heading');
    expect(heading?.tagName).toBe('H3');
    expect(heading?.textContent?.trim()).toBe('Get started');
    expect(root?.getAttribute('aria-labelledby')).toBe(heading?.id);
    expect(root?.hasAttribute('aria-label')).toBe(false);
    expect(container.querySelector('.cinder-steps__progress')?.textContent).toBe('0 of 3 done');
  });

  test('without a heading the section is named by label and draws no header', () => {
    const { container } = render(Steps, {
      steps: checklistSteps,
      variant: 'checklist',
      label: 'First run',
    });
    const root = container.querySelector('.cinder-steps');
    expect(root?.getAttribute('aria-label')).toBe('First run');
    expect(container.querySelector('.cinder-steps__header')).toBeNull();
  });

  test('headingLevel sets the heading tag and clamps a bad value', () => {
    const { container } = render(Steps, {
      steps: checklistSteps,
      variant: 'checklist',
      heading: 'Get started',
      headingLevel: 2,
    });
    expect(container.querySelector('.cinder-steps__heading')?.tagName).toBe('H2');
    cleanup();
    const clamped = render(Steps, {
      steps: checklistSteps,
      variant: 'checklist',
      heading: 'Get started',
      headingLevel: 9 as never,
    });
    expect(clamped.container.querySelector('.cinder-steps__heading')?.tagName).toBe('H6');
  });

  test('the first step that is not done is current, and later ones are upcoming', () => {
    const { container } = render(Steps, {
      steps: checklistSteps,
      variant: 'checklist',
      heading: 'Get started',
    });
    expect(itemsOf(container).map((item) => item.getAttribute('data-cinder-state'))).toEqual([
      'current',
      'upcoming',
      'upcoming',
    ]);
    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain(
      'Connect a provider',
    );
  });

  test('steps complete in any order: done steps are complete wherever they sit', () => {
    const steps = checklistSteps.map((step) => ({ ...step, done: step.id === 'agent' }));
    const { container } = render(Steps, { steps, variant: 'checklist', heading: 'Get started' });
    expect(itemsOf(container).map((item) => item.getAttribute('data-cinder-state'))).toEqual([
      'current',
      'complete',
      'upcoming',
    ]);
    expect(container.querySelector('.cinder-steps__progress')?.textContent).toBe('1 of 3 done');
  });

  test('two done steps leave the last one current and read "2 of 3 done"', () => {
    const steps = checklistSteps.map((step) => ({ ...step, done: step.id !== 'hello' }));
    const { container } = render(Steps, { steps, variant: 'checklist', heading: 'Get started' });
    const items = itemsOf(container);
    expect(items.map((item) => item.getAttribute('data-cinder-state'))).toEqual([
      'complete',
      'complete',
      'current',
    ]);
    expect(container.querySelector('.cinder-steps__progress')?.textContent).toBe('2 of 3 done');
    // A done step announces itself and shows a check rather than its number.
    expect(items[0]?.querySelector('svg.cinder-steps__check')).not.toBeNull();
    expect(items[0]?.textContent).toContain('Completed');
    expect(items[2]?.querySelector('.cinder-steps__index')?.textContent).toBe('3');
  });

  test('every step done leaves no current step', () => {
    const steps = checklistSteps.map((step) => ({ ...step, done: true }));
    const { container } = render(Steps, { steps, variant: 'checklist', heading: 'Get started' });
    expect(container.querySelector('[aria-current]')).toBeNull();
    expect(container.querySelector('.cinder-steps__progress')?.textContent).toBe('3 of 3 done');
  });

  test('progressLabel replaces the counter text', () => {
    const { container } = render(Steps, {
      steps: checklistSteps,
      variant: 'checklist',
      heading: 'Get started',
      progressLabel: (done: number, total: number) => `${done}/${total}`,
    });
    expect(container.querySelector('.cinder-steps__progress')?.textContent).toBe('0/3');
  });

  test('renders each step action beside its body and passes the step state in', () => {
    const { container } = render(Steps, {
      steps: checklistSteps,
      variant: 'checklist',
      heading: 'Get started',
    });
    const actions = [...container.querySelectorAll('.cinder-steps__action')];
    expect(actions).toHaveLength(3);
    expect(actions.map((action) => action.textContent?.trim())).toEqual([
      'current',
      'upcoming',
      'upcoming',
    ]);
    // The action is a sibling of the body, never inside the marker or the body.
    for (const action of actions) {
      expect(action.closest('.cinder-steps__body')).toBeNull();
      expect(action.closest('.cinder-steps__marker')).toBeNull();
    }
  });

  test('draws no connector and omits the action of a step that has none', () => {
    const steps: StepItem[] = checklistSteps.map(({ action, ...step }, index) =>
      index === 0 ? { ...step, done: true } : { ...step, action },
    );
    const { container } = render(Steps, { steps, variant: 'checklist', heading: 'Get started' });
    expect(container.querySelector('.cinder-steps__connector')).toBeNull();
    expect(container.querySelectorAll('.cinder-steps__action')).toHaveLength(2);
  });

  test('stepper ignores per-step actions and done flags', () => {
    const { container } = render(Steps, {
      steps: checklistSteps.map((step) => ({ ...step, done: true })),
      currentStep: 1,
    });
    expect(container.querySelector('.cinder-steps__action')).toBeNull();
    expect(itemsOf(container).map((item) => item.getAttribute('data-cinder-state'))).toEqual([
      'complete',
      'current',
      'upcoming',
    ]);
  });

  test('an unknown variant behaves as the stepper', () => {
    const { container } = render(Steps, {
      steps: checklistSteps,
      currentStep: 0,
      variant: 'bogus' as never,
    });
    expect(container.querySelector('nav.cinder-steps')).not.toBeNull();
  });

  // COR-2489: the checklist was a bordered card with a filled header band, a box among Home's
  // boxless sections. It is drawn as GroupedList is drawn.
  test('is drawn as a grouped list: no outer border on the root, no header band, no filled rows, and the list edged only by the page hairline', () => {
    const root = declarationsFor(stepsCss, ".cinder-steps[data-cinder-variant='checklist']");
    expect(root.has('border')).toBe(false);
    expect(root.has('background')).toBe(false);
    expect(root.has('border-radius')).toBe(false);

    const header = declarationsFor(stepsCss, '.cinder-steps__header');
    expect(header.has('background')).toBe(false);
    expect(header.has('border-block-end')).toBe(false);
    expect(header.has('padding-inline')).toBe(false);

    // The rows are one rounded surface in the raised tone, as GroupedList's group is.
    const groupedListCss = readFileSync(
      new URL(
        '../../../../grouped-list/src/components/grouped-list/grouped-list.css',
        import.meta.url,
      ),
      'utf8',
    );
    const group = declarationsFor(groupedListCss, '.cinder-grouped-list__group');
    const list = declarationsFor(
      stepsCss,
      ".cinder-steps[data-cinder-variant='checklist'] .cinder-steps__list",
    );
    expect(list.get('background')).toBe(group.get('background'));
    expect(list.get('border-radius')).toBe(group.get('border-radius'));
    // Its only edge is the page hairline (COR-2697), drawn on a `::after` overlay that takes no layout:
    // the structural border on the white light page, transparent in dark.
    expect(list.has('border')).toBe(false);
    const listEdge = declarationsFor(
      stepsCss,
      ".cinder-steps[data-cinder-variant='checklist'] .cinder-steps__list::after",
    );
    expect(listEdge.get('border')).toBe(
      'var(--cinder-border-width) solid var(--_cinder-page-edge)',
    );

    // A row draws no fill and no border of its own; its separator starts at the text.
    const row = declarationsFor(
      stepsCss,
      ".cinder-steps[data-cinder-variant='checklist'] .cinder-steps__item",
    );
    expect(row.has('background')).toBe(false);
    expect(row.has('border-block-end')).toBe(false);
    const separator = declarationsFor(
      stepsCss,
      ".cinder-steps[data-cinder-variant='checklist'] .cinder-steps__item:not(:last-child)::after",
    );
    expect(separator.get('border-block-end')).toBe(
      'var(--cinder-border-width) solid var(--cinder-border-faint)',
    );
    expect(separator.get('margin-inline-start')).toBe(
      'calc(var(--cinder-space-4) + var(--_marker-size) + var(--cinder-space-3))',
    );
  });

  test('the stylesheet gives it a 24px marker row and a stacking action', () => {
    const base = declarationsFor(stepsCss, '.cinder-steps');
    expect(base.get('--_marker-size')).toBe('1.5rem');
    const done = declarationsFor(
      stepsCss,
      ".cinder-steps[data-cinder-variant='checklist'] [data-cinder-state='complete'] .cinder-steps__marker",
    );
    expect(done.get('background')).toBe('var(--cinder-status-success-background)');
    const current = declarationsFor(
      stepsCss,
      ".cinder-steps[data-cinder-variant='checklist'] [data-cinder-state='current'] .cinder-steps__marker",
    );
    expect(current.get('background')).toBe('var(--cinder-accent-solid)');
    expect(stepsCss).toContain('@container cinder-steps (max-width: 28rem)');
  });

  // Owner, 2026-11-19: step 1 was a filled circle and steps 2 and 3 bare numbers. Every open step is
  // a numbered circle: an upcoming one draws its edge.
  test('draws every open step as a numbered circle, an upcoming one with its edge', () => {
    const upcoming = declarationsFor(
      stepsCss,
      ".cinder-steps[data-cinder-variant='checklist'] [data-cinder-state='upcoming'] .cinder-steps__marker",
    );
    expect(upcoming.get('box-shadow')).toBe(
      'inset 0 0 0 var(--cinder-border-width) var(--cinder-border-control)',
    );
    const { container } = render(Steps, { steps: checklistSteps, variant: 'checklist' });
    const markers = itemsOf(container).map((item) => item.querySelector('.cinder-steps__marker'));
    expect(
      markers.map((marker) => marker?.querySelector('.cinder-steps__index')?.textContent),
    ).toEqual(['1', '2', '3']);
  });
});

describe('Steps status variant', () => {
  const restartSteps = [
    { id: 'saved', label: 'Saved your choice', done: true },
    { id: 'stopped', label: 'Stopped the server', done: true },
    { id: 'starting', label: 'Starting Interborough' },
    { id: 'plugins', label: 'Checking plugins' },
  ];

  test('is a status region named by label, with no navigation landmark', () => {
    const { container } = render(Steps, {
      steps: restartSteps,
      variant: 'status',
      label: 'Restart progress',
    });
    const root = container.querySelector('.cinder-steps');
    expect(root?.tagName).toBe('DIV');
    expect(root?.getAttribute('role')).toBe('status');
    expect(root?.getAttribute('aria-label')).toBe('Restart progress');
    expect(container.querySelector('nav')).toBeNull();
  });

  test('shows a check, a spinner and a hollow circle, and announces each state in words', () => {
    const { container } = render(Steps, { steps: restartSteps, variant: 'status' });
    const items = itemsOf(container);
    expect(items.map((item) => item.getAttribute('data-cinder-state'))).toEqual([
      'complete',
      'complete',
      'current',
      'upcoming',
    ]);
    expect(items[0]?.querySelector('svg.cinder-steps__check')).not.toBeNull();
    expect(items[2]?.querySelector('.cinder-steps__spinner')).not.toBeNull();
    expect(items[3]?.querySelector('.cinder-steps__pending')).not.toBeNull();
    const words = items.map((item) => item.querySelector('.cinder-steps__sr-only')?.textContent);
    expect(words).toEqual(['Completed', 'Completed', 'In progress', 'Pending']);
    // The marks are decorative; the words carry the state.
    for (const item of items) {
      expect(item.querySelector('.cinder-steps__marker')?.getAttribute('aria-hidden')).toBe('true');
    }
    expect(container.querySelector('.cinder-steps__index')).toBeNull();
    expect(container.querySelector('.cinder-steps__connector')).toBeNull();
  });

  test('currentLabel and pendingLabel replace the announced words', () => {
    const { container } = render(Steps, {
      steps: restartSteps,
      variant: 'status',
      currentLabel: 'Working',
      pendingLabel: 'Waiting',
    });
    const words = itemsOf(container).map(
      (item) => item.querySelector('.cinder-steps__sr-only')?.textContent,
    );
    expect(words).toEqual(['Completed', 'Completed', 'Working', 'Waiting']);
  });

  test('the list reads in order and marks the running step as current', () => {
    const { container } = render(Steps, { steps: restartSteps, variant: 'status' });
    expect(
      itemsOf(container).map((item) =>
        item.querySelector('.cinder-steps__label')?.textContent?.trim(),
      ),
    ).toEqual([
      'Saved your choice',
      'Stopped the server',
      'Starting Interborough',
      'Checking plugins',
    ]);
    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain(
      'Starting Interborough',
    );
  });

  test('the spinner animation is driven by the shared spin duration, so reduced motion stops it', () => {
    const spinner = declarationsFor(stepsCss, '.cinder-steps__spinner::before');
    expect(spinner.get('animation')).toBe(
      'cinder-steps-spin var(--cinder-duration-spin) linear infinite',
    );
  });
});

describe.each(['status', 'checklist'] as const)('Steps %s unknown state', (variant) => {
  test.each([0, 1, 2])('leaves no current step when step %i is unknown', (unknownIndex) => {
    const steps: StepItem[] = checklistSteps.map((step, index) => ({
      ...step,
      done: index < unknownIndex,
      ...(index === unknownIndex ? { state: 'unknown' } : {}),
    }));

    const { container } = render(Steps, { steps, variant, heading: 'Progress' });
    const items = itemsOf(container);
    const expected: StepItemState[] = [
      ...Array<StepItemState>(unknownIndex).fill('complete'),
      'unknown',
      ...Array<StepItemState>(steps.length - unknownIndex - 1).fill('upcoming'),
    ];
    expect(items.map((item) => item.dataset['cinderState'])).toEqual(expected);
    expect(container.querySelector('[aria-current], .cinder-steps__spinner')).toBeNull();
    expect(
      items[unknownIndex]?.querySelector('[aria-hidden="true"] > .cinder-steps__unknown'),
    ).not.toBeNull();
    if (variant === 'checklist') {
      expect(container.querySelector('.cinder-steps__progress')?.textContent).toBe(
        `${unknownIndex} of 3 done`,
      );
      expect(items[unknownIndex]?.querySelector('[data-testid="action"]')?.textContent).toBe(
        'unknown',
      );
    }
  });
});

test('the stepper derives its state from currentStep when a step is marked unknown', () => {
  const steps: StepItem[] = checklistSteps.map((step) => ({ ...step, state: 'unknown' }));
  const { container } = render(Steps, { steps, currentStep: 1 });
  expect(itemsOf(container).map((item) => item.dataset['cinderState'])).toEqual([
    'complete',
    'current',
    'upcoming',
  ]);
  expect(container.querySelector('.cinder-steps__unknown')).toBeNull();
});

test('an unknown checklist step stays unfinished even when done is set', () => {
  const { container } = render(Steps, {
    steps: [
      { id: 'update', label: 'Apply update', done: true, state: 'unknown' },
      { id: 'refresh', label: 'Refresh results' },
    ],
    variant: 'checklist',
    heading: 'Update progress',
  });
  expect(itemsOf(container).map((item) => item.dataset['cinderState'])).toEqual([
    'unknown',
    'upcoming',
  ]);
  expect(container.querySelector('.cinder-steps__progress')?.textContent).toBe('0 of 2 done');
});

test('the unknown ring matches the pending ring size and uses a static currentColor border', () => {
  const pending = declarationsFor(stepsCss, '.cinder-steps__pending');
  const unknown = declarationsFor(stepsCss, '.cinder-steps__unknown');
  expect(Object.fromEntries(pending)).toEqual({
    'inline-size': '0.875rem',
    'block-size': '0.875rem',
    'box-sizing': 'border-box',
    border: '1.5px solid currentColor',
    'border-radius': 'var(--cinder-radius-full)',
  });
  expect(Object.fromEntries(unknown)).toEqual({
    ...Object.fromEntries(pending),
    border: '1.5px dashed currentColor',
  });
  // The spinner's still box is the rings' size; the ring turns inside it.
  expect(Object.fromEntries(declarationsFor(stepsCss, '.cinder-steps__spinner'))).toMatchObject({
    'inline-size': pending.get('inline-size'),
    'block-size': pending.get('block-size'),
  });
  expect(
    Object.fromEntries(declarationsFor(stepsCss, '.cinder-steps__spinner::before')),
  ).toMatchObject({
    inset: '0',
    'box-sizing': 'border-box',
    'border-radius': 'var(--cinder-radius-full)',
    border: '2px solid currentColor',
    'border-inline-end-color': 'transparent',
    animation: 'cinder-steps-spin var(--cinder-duration-spin) linear infinite',
  });
});

describe('Steps horizontal width', () => {
  test('a wide stepper stops growing each step, and the stacked layout lifts the cap', () => {
    expect(stepsCss).toMatch(
      /\.cinder-steps\[data-cinder-orientation='horizontal'\] \.cinder-steps__item\s*\{[^}]*max-inline-size:\s*14rem;/,
    );
    expect(stepsCss).toMatch(
      /@container cinder-steps \(max-width: 32rem\)\s*\{[\s\S]*?\.cinder-steps__item\s*\{\s*flex:\s*none;\s*max-inline-size:\s*none;/,
    );
  });
});
