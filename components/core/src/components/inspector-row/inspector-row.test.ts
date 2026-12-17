/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, waitFor } = await import('@testing-library/svelte');
const { default: InspectorRow } = await import('./inspector-row.svelte');
const { default: EditorFixture } = await import('./inspector-row-editor-fixture.svelte');

const text = (value: string) => createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

const options = [
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
];

describe('InspectorRow anatomy', () => {
  test('renders the label as the term and the value as the definition', () => {
    const { container } = render(InspectorRow, {
      props: { label: 'Created', value: text('Nov 10') },
    });
    expect(container.querySelector('dt')?.textContent?.trim()).toBe('Created');
    expect(container.querySelector('dd')?.textContent?.trim()).toBe('Nov 10');
  });

  test('a row with no kind or editor is read-only: no button and no chevron', () => {
    const { container } = render(InspectorRow, {
      props: { label: 'Created', value: text('Nov 10') },
    });
    const row = container.querySelector('.cinder-inspector-row');
    expect(row?.hasAttribute('data-cinder-readonly')).toBe(true);
    expect(row?.hasAttribute('data-cinder-editable')).toBe(false);
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('.cinder-inspector-row__chevron')).toBeNull();
  });

  test('an editable row is a button named by its label and value, with a chevron', () => {
    const { container } = render(InspectorRow, {
      props: { label: 'Title', value: text('Plan'), kind: 'text', current: 'Plan' },
    });
    const row = container.querySelector('.cinder-inspector-row');
    expect(row?.hasAttribute('data-cinder-editable')).toBe(true);
    expect(row?.hasAttribute('data-cinder-readonly')).toBe(false);
    const button = container.querySelector('button');
    const labelledBy = (button?.getAttribute('aria-labelledby') ?? '').split(' ');
    expect(labelledBy).toHaveLength(2);
    expect(container.querySelector(`[id="${labelledBy[0]}"]`)?.textContent).toContain('Title');
    expect(container.querySelector(`[id="${labelledBy[1]}"]`)?.textContent).toContain('Plan');
    expect(container.querySelector('.cinder-inspector-row__chevron')).not.toBeNull();
  });

  test('disabled draws an editable row as read-only', () => {
    const { container } = render(InspectorRow, {
      props: { label: 'Title', value: text('Plan'), kind: 'text', disabled: true },
    });
    expect(container.querySelector('button')).toBeNull();
    expect(
      container.querySelector('.cinder-inspector-row')?.hasAttribute('data-cinder-readonly'),
    ).toBe(true);
  });

  test('draws the icon before the label, hidden from assistive technology', () => {
    const { container } = render(InspectorRow, {
      props: { label: 'Due', value: text('Fri'), icon: text('i') },
    });
    const icon = container.querySelector('.cinder-inspector-row__icon');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('dt')?.firstElementChild).toBe(icon);
  });

  test('merges a custom class', () => {
    const { container } = render(InspectorRow, {
      props: { label: 'A', value: text('B'), class: 'extra' },
    });
    expect(container.querySelector('.cinder-inspector-row')?.classList.contains('extra')).toBe(
      true,
    );
  });
});

describe('InspectorRow text editor', () => {
  test('activation opens a focused text field that starts from the current value', async () => {
    const { container } = render(InspectorRow, {
      props: { label: 'Title', value: text('Plan'), kind: 'text', current: 'Plan' },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    const field = container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(field.value).toBe('Plan');
    expect(field.getAttribute('aria-label')).toBe('Edit Title');
    expect(container.querySelector('button')).toBeNull();
    await waitFor(() => expect(document.activeElement === field).toBe(true));
  });

  test('Enter commits the typed value and returns focus to the row', async () => {
    const commits: unknown[] = [];
    const { container } = render(InspectorRow, {
      props: {
        label: 'Title',
        value: text('Plan'),
        kind: 'text',
        current: 'Plan',
        onCommit: (next: unknown) => commits.push(next),
      },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    const field = container.querySelector('input') as HTMLInputElement;
    await fireEvent.input(field, { target: { value: 'Launch' } });
    await fireEvent.keyDown(field, { key: 'Enter' });
    expect(commits).toEqual(['Launch']);
    expect(container.querySelector('input')).toBeNull();
    const button = container.querySelector('button') as HTMLButtonElement;
    await waitFor(() => expect(document.activeElement === button).toBe(true));
  });

  test('Escape cancels without committing and returns focus to the row', async () => {
    const commits: unknown[] = [];
    let cancels = 0;
    const { container } = render(InspectorRow, {
      props: {
        label: 'Title',
        value: text('Plan'),
        kind: 'text',
        current: 'Plan',
        onCommit: (next: unknown) => commits.push(next),
        onCancel: () => cancels++,
      },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    const field = container.querySelector('input') as HTMLInputElement;
    await fireEvent.input(field, { target: { value: 'Discarded' } });
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(commits).toEqual([]);
    expect(cancels).toBe(1);
    expect(container.querySelector('input')).toBeNull();
    const button = container.querySelector('button') as HTMLButtonElement;
    await waitFor(() => expect(document.activeElement === button).toBe(true));
  });

  test('leaving the field commits the typed value once', async () => {
    const commits: unknown[] = [];
    const { container } = render(InspectorRow, {
      props: {
        label: 'Title',
        value: text('Plan'),
        kind: 'text',
        current: 'Plan',
        onCommit: (next: unknown) => commits.push(next),
      },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    const field = container.querySelector('input') as HTMLInputElement;
    await fireEvent.input(field, { target: { value: 'Ship it' } });
    await fireEvent.blur(field);
    expect(commits).toEqual(['Ship it']);
  });

  test('a custom edit label names the editor', async () => {
    const { container } = render(InspectorRow, {
      props: {
        label: 'Title',
        value: text('Plan'),
        kind: 'text',
        current: 'Plan',
        editLabel: 'Rename the plan',
      },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    expect(container.querySelector('input')?.getAttribute('aria-label')).toBe('Rename the plan');
  });
});

describe('InspectorRow select, date and toggle', () => {
  test('a select opens with its options and commits the chosen value', async () => {
    const commits: unknown[] = [];
    const { container } = render(InspectorRow, {
      props: {
        label: 'Status',
        value: text('Open'),
        kind: 'select',
        current: 'open',
        options,
        onCommit: (next: unknown) => commits.push(next),
      },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    const select = container.querySelector('select') as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual(['open', 'closed']);
    await fireEvent.change(select, { target: { value: 'closed' } });
    expect(commits).toEqual(['closed']);
    expect(container.querySelector('select')).toBeNull();
  });

  test('a date opens a date field and Enter commits its value', async () => {
    const commits: unknown[] = [];
    const { container } = render(InspectorRow, {
      props: {
        label: 'Due',
        value: text('Fri'),
        kind: 'date',
        current: '2026-11-30',
        onCommit: (next: unknown) => commits.push(next),
      },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    const field = container.querySelector('input[type="date"]') as HTMLInputElement;
    expect(field.value).toBe('2026-11-30');
    await fireEvent.input(field, { target: { value: '2026-12-01' } });
    await fireEvent.keyDown(field, { key: 'Enter' });
    expect(commits).toEqual(['2026-12-01']);
  });

  test('a toggle is a switch that commits the opposite state without opening an editor', async () => {
    const commits: unknown[] = [];
    const { container } = render(InspectorRow, {
      props: {
        label: 'Notify',
        value: text('On'),
        kind: 'toggle',
        current: true,
        onCommit: (next: unknown) => commits.push(next),
      },
    });
    const button = container.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('role')).toBe('switch');
    expect(button.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('.cinder-inspector-row__switch')).not.toBeNull();
    expect(container.querySelector('.cinder-inspector-row__chevron')).toBeNull();
    await fireEvent.click(button);
    expect(commits).toEqual([false]);
    expect(container.querySelector('input')).toBeNull();
  });

  test('a switch is named by its label alone, so the state is announced once by aria-checked', () => {
    const { container } = render(InspectorRow, {
      props: { label: 'Notify', value: text('On'), kind: 'toggle', current: true },
    });
    const button = container.querySelector('button') as HTMLButtonElement;
    const label = container.querySelector('dt') as HTMLElement;
    expect(button.getAttribute('aria-labelledby')).toBe(label.id);
  });

  test('a non-toggle trigger is named by its label and its value', () => {
    const { container } = render(InspectorRow, {
      props: { label: 'Name', value: text('Ada'), kind: 'text', current: 'Ada' },
    });
    const button = container.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('aria-labelledby')?.split(' ')).toHaveLength(2);
  });

  test('an inline select draws the shared field chevron in place of the browser arrow', async () => {
    const { container } = render(InspectorRow, {
      props: {
        label: 'Status',
        value: text('Open'),
        kind: 'select',
        current: 'open',
        options: [{ value: 'open', label: 'Open' }],
      },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    const wrapper = container.querySelector('.cinder-inspector-row__select') as HTMLElement;
    expect(wrapper.querySelector('select.cinder-inspector-row__field--select')).not.toBeNull();
    expect(wrapper.querySelector('.cinder-_field-chevron')).not.toBeNull();
  });
});

describe('InspectorRow popover editor', () => {
  test('the row is a popover trigger and a commit from the editor reports its value', async () => {
    const commits: unknown[] = [];
    const { container } = render(EditorFixture, {
      props: { onCommit: (next: unknown) => commits.push(next) },
    });
    const button = container.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(document.querySelector('[data-testid="pick"]')).not.toBeNull());
    await fireEvent.click(document.querySelector('[data-testid="pick"]') as HTMLElement);
    expect(commits).toEqual(['Grace']);
    await waitFor(() => expect(button.getAttribute('aria-expanded')).toBe('false'));
  });

  test('the popover lines up with the inline end of the value it edits, so it never overhangs the card', async () => {
    const { container } = render(EditorFixture, { props: { onCommit: () => {} } });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    await waitFor(() => expect(document.querySelector('[data-testid="pick"]')).not.toBeNull());
    const panel = document
      .querySelector('[data-testid="pick"]')
      ?.closest('[data-cinder-placement]') as HTMLElement;
    expect(panel.getAttribute('data-cinder-placement')).toStartWith('bottom-end');
  });

  test('a cancel from the editor reports a cancel and never a commit', async () => {
    const commits: unknown[] = [];
    let cancels = 0;
    const { container } = render(EditorFixture, {
      props: { onCommit: (next: unknown) => commits.push(next), onCancel: () => cancels++ },
    });
    await fireEvent.click(container.querySelector('button') as HTMLButtonElement);
    await waitFor(() => expect(document.querySelector('[data-testid="drop"]')).not.toBeNull());
    await fireEvent.click(document.querySelector('[data-testid="drop"]') as HTMLElement);
    expect(cancels).toBe(1);
    expect(commits).toEqual([]);
  });
});

describe('InspectorRow stylesheet', () => {
  const css = readFileSync(new URL('./inspector-row.css', import.meta.url), 'utf8');

  test('uses a 140px label column, a 44px minimum height and an inset separator', () => {
    expect(css).toMatch(/\.cinder-inspector-row \{[^}]*grid-template-columns: 8\.75rem/);
    expect(css).toMatch(/\.cinder-inspector-row \{[^}]*min-block-size: 2\.75rem/);
    expect(css).toMatch(
      /:not\(:last-child\)::after \{[^}]*margin-inline-start: var\(--cinder-space-4\)/,
    );
  });

  test('the label is muted and the value keeps the default text colour', () => {
    expect(css).toMatch(/__label \{[^}]*color: var\(--cinder-text-muted\)/);
    expect(css).toMatch(/\.cinder-inspector-row \{[^}]*color: var\(--cinder-text-default\)/);
  });

  test('an editable row draws a hover tint and a chevron, and a read-only row does not', () => {
    expect(css).toMatch(/__trigger:hover \{[^}]*background: var\(--cinder-surface-hover\)/);
    expect(css).toMatch(/__chevron \{[^}]*color: var\(--cinder-text-subtle\)/);
    expect(css).not.toMatch(/\[data-cinder-readonly\][^{]*:hover/);
  });

  test("below 23rem of the inspector's own width the label stacks above the value", () => {
    expect(css).not.toMatch(/@media[^{]*width/);
    // Not 700px: a 28rem inspector keeps a suggested value on its label's line (COR-2441).
    expect(css).not.toMatch(/@container[^{]*700px/);
    expect(css).toMatch(
      /@container cinder-inspector \(width < 23rem\) \{\s*\.cinder-inspector-row \{[^}]*grid-template-columns: minmax\(0, 1fr\)/,
    );
  });

  test('a stacked row gives the chevron the value own block padding so it centres on the value line', () => {
    expect(css).toMatch(
      /@container cinder-inspector \(width < 23rem\)[^@]*\.cinder-inspector-row__chevron \{[^}]*padding-block: var\(--cinder-space-1\) var\(--cinder-space-2-5\)/,
    );
  });

  test('styles parts by class, never by element descendant', () => {
    expect(css).not.toMatch(/\.cinder-inspector-row[\w-]*\s+(span|p|div|a|li|dt|dd)\b/);
  });
});

describe('InspectorRow editor geometry', () => {
  const css = readFileSync(new URL('./inspector-row.css', import.meta.url), 'utf8');

  test('an editor field is 32px with a snug line that fits inside it, so opening it never grows the row', () => {
    expect(css).toMatch(/\.cinder-inspector-row__field \{[^}]*min-block-size: 2rem/);
    expect(css).toMatch(
      /\.cinder-inspector-row__field \{[^}]*line-height: var\(--cinder-leading-snug\)/,
    );
  });

  test("an editor field is pulled back by its own padding and edge, so its text starts where the value's did", () => {
    expect(css).toMatch(
      /\.cinder-inspector-row__field \{[^}]*margin-inline-start: calc\(-1 \* \(var\(--cinder-space-2\) \+ var\(--cinder-border-width\)\)\)/,
    );
    expect(css).toMatch(
      /\.cinder-inspector-row__select \{[^}]*margin-inline-start: calc\(-1 \* \(var\(--cinder-space-2\) \+ var\(--cinder-border-width\)\)\)/,
    );
  });

  test('the switch sits as far from the end edge as the label does from the start edge', () => {
    expect(css).toMatch(
      /\.cinder-inspector-row__switch \{[^}]*margin-inline-end: var\(--cinder-space-4\)/,
    );
  });

  test('an editor is one underline on the row, not a second bordered box inside the card', () => {
    expect(css).toMatch(/\.cinder-inspector-row__field \{[^}]*background: transparent/);
    expect(css).toMatch(
      /\.cinder-inspector-row__field \{[^}]*border-block-end-color: var\(--cinder-control-border\)/,
    );
    expect(css).toMatch(/\.cinder-inspector-row__field \{[^}]*border-radius: 0/);
  });

  test('closing a text editor with Escape puts focus back on that row, not another', async () => {
    const { container } = render(InspectorRow, {
      label: 'Title',
      kind: 'text',
      current: 'A',
      value: text('A'),
    });
    const trigger = container.querySelector('button') as HTMLButtonElement;
    await fireEvent.click(trigger);
    const field = container.querySelector('input') as HTMLInputElement;
    await waitFor(() => expect(document.activeElement === field).toBe(true));
    await fireEvent.keyDown(field, { key: 'Escape' });
    const rowTrigger = container.querySelector('.cinder-inspector-row__trigger');
    await waitFor(() => expect(document.activeElement === rowTrigger).toBe(true));
  });
});
