/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import type { PasskeySummary, WayIn } from './passkey-list.types.ts';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: PasskeyList } = await import('./passkey-list.svelte');

afterEach(() => cleanup());

const LAPTOP: PasskeySummary = {
  id: 'pk-1',
  name: 'Work laptop',
  synced: true,
  authenticatorId: 'authenticator-1',
  createdAt: '2025-03-03T12:00:00.000Z',
  lastUsedAt: '2025-04-04T12:00:00.000Z',
};
const KEY: PasskeySummary = {
  ...LAPTOP,
  id: 'pk-2',
  name: 'Security key',
  synced: false,
  createdAt: '2025-05-05T12:00:00.000Z',
  lastUsedAt: '2025-06-06T12:00:00.000Z',
};
const WAYS: WayIn[] = [
  { kind: 'passkey', id: 'pk-1', label: 'Work laptop' },
  { kind: 'passkey', id: 'pk-2', label: 'Security key' },
  { kind: 'email', id: 'email-1', label: 'ada@example.com' },
  { kind: 'oauth', id: 'pk-1', label: 'GitHub' },
];
const BASE = { passkeys: [LAPTOP, KEY], waysIn: WAYS, removeAction: '/auth/passkeys/remove' };

const rows = (container: HTMLElement) => [
  ...container.querySelectorAll('li.cinder-passkey-list__row'),
];

test('shows each passkey: name, whether it is synced, when added and last used (AC10)', () => {
  const { container } = render(PasskeyList, BASE);
  const [laptop, key] = rows(container);
  for (const [row, passkey, synced] of [
    [laptop!, LAPTOP, 'Synced'],
    [key!, KEY, 'Not synced'],
  ] as const) {
    expect(row.querySelector('.cinder-passkey-list__name')?.textContent).toBe(passkey.name);
    expect(row.querySelector('.cinder-badge')?.textContent?.trim()).toBe(synced);
    const times = [...row.querySelectorAll('time')];
    expect(times.map((time) => time.getAttribute('datetime'))).toEqual([
      passkey.createdAt,
      passkey.lastUsedAt,
    ]);
    expect(times.map((time) => time.parentElement?.textContent?.trim().split(/\s/u)[0])).toEqual([
      'Added',
      'Last',
    ]);
  }
});

test('shows a passkey with no last use as never used', () => {
  const { container } = render(PasskeyList, {
    ...BASE,
    passkeys: [{ ...LAPTOP, lastUsedAt: null }],
  });
  const row = rows(container)[0]!;
  expect(row.textContent).toMatch(/Last used\s+never/u);
  expect(row.querySelectorAll('time')).toHaveLength(1);
});

test('the add button calls onAdd once a press (AC10)', async () => {
  const onAdd = mock();
  render(PasskeyList, { ...BASE, onAdd });
  await fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
  expect(onAdd).toHaveBeenCalledTimes(1);
});

test('the add button is busy and ignores presses while onAdd is unfinished', async () => {
  const pending = Promise.withResolvers<void>();
  const onAdd = mock(() => pending.promise);
  render(PasskeyList, { ...BASE, onAdd });
  const button = screen.getByRole('button', { name: 'Add a passkey' });
  await fireEvent.click(button);
  await fireEvent.click(button);
  expect(onAdd).toHaveBeenCalledTimes(1);
  expect(button.getAttribute('aria-busy')).toBe('true');
  pending.resolve();
});

describe('removing (AC11)', () => {
  test('lists every other way in and posts the id to removeAction', () => {
    const { container } = render(PasskeyList, { ...BASE, returnTo: '/settings' });
    const confirm = rows(container)[0]!.querySelector('details')!;
    expect([...confirm.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
      'Security key',
      'ada@example.com',
      'GitHub',
    ]);
    const form = confirm.querySelector('form')!;
    expect(form.getAttribute('action')).toBe('/auth/passkeys/remove');
    expect(form.getAttribute('method')).toBe('post');
    expect([...form.querySelectorAll('input')].map((input) => [input.name, input.value])).toEqual([
      ['id', 'pk-1'],
      ['returnTo', '/settings'],
    ]);
    // The summary is styled as a Button by its classes; a size class Button lacks draws it square.
    expect(confirm.querySelector('summary')?.classList).toContain('button-size-medium');
  });

  test('names the control for what it does, closed and open, and asks the question', () => {
    const { container } = render(PasskeyList, BASE);
    const confirm = rows(container)[0]!.querySelector('details')!;
    const summary = confirm.querySelector('summary')!;
    // Both names are in server HTML; the stylesheet shows the one the disclosure's state calls for.
    expect(summary.hasAttribute('aria-label')).toBe(false);
    const state = (name: string) => summary.querySelector(`.cinder-passkey-list__when-${name}`)!;
    expect(state('closed').textContent?.trim()).toBe('Remove passkey Work laptop');
    expect(state('open').textContent?.trim()).toBe(
      'Close the removal confirmation for Work laptop',
    );
    expect(confirm.querySelector('.cinder-passkey-list__question')?.textContent).toBe(
      'Remove this passkey?',
    );
  });

  test('refuses the only way in, and says why in visible text', () => {
    const { container } = render(PasskeyList, { ...BASE, passkeys: [LAPTOP], waysIn: [WAYS[0]!] });
    expect(container.querySelector('details, form')).toBeNull();
    const button = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Remove passkey Work laptop',
    });
    expect(button.disabled).toBe(true);
    const reason = container.querySelector(`#${button.getAttribute('aria-describedby')}`)!;
    expect(reason.textContent).toContain('only way to sign in');
    expect(reason.classList.contains('cinder-sr-only')).toBe(false);
  });
});

test('announces the error and the result (AC14)', () => {
  const { container } = render(PasskeyList, {
    ...BASE,
    error: 'Could not remove it.',
    status: 'Passkey added.',
  });
  expect(screen.getByRole('alert').textContent).toContain('Could not remove it.');
  expect(
    container.querySelector('.cinder-passkey-list__status[role="status"]')?.textContent,
  ).toContain('Passkey added.');
});

test('draws one empty state holding the add button', () => {
  const { container } = render(PasskeyList, { ...BASE, passkeys: [] });
  expect(container.querySelectorAll('.cinder-empty-state')).toHaveLength(1);
  expect(container.querySelector('ul')).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Add a passkey' })).toHaveLength(1);
});

test('replaces every default string through props (AC18)', async () => {
  const replaced = {
    label: 'T1',
    syncedLabel: 'T2',
    notSyncedLabel: 'T3',
    addedLabel: 'T4',
    lastUsedLabel: 'T5',
    addLabel: 'T6',
    removeLabel: () => 'T7',
    closeConfirmLabel: () => 'T14',
    confirmQuestion: 'T15',
    remainingLabel: 'T8',
    confirmLabel: 'T9',
    lastWayInReason: 'T10',
    emptyTitle: 'T11',
    emptyDescription: 'T12',
    loadingStatus: 'T13',
  };
  const defaults = [
    'Passkeys',
    'Synced',
    'Not synced',
    'Added',
    'Last used',
    'Add a passkey',
    'Remove passkey',
    'removal confirmation',
    'Remove this passkey',
    'still sign in',
    'only way',
    'No passkeys',
    'fingerprint',
    'Working',
  ];
  const ways = WAYS.map((way) => ({ ...way, label: `way ${way.kind}` }));
  for (const state of [{}, { passkeys: [] }, { passkeys: [LAPTOP], waysIn: [] }]) {
    const { container } = render(PasskeyList, { ...BASE, waysIn: ways, ...state, ...replaced });
    const form = container.querySelector('form');
    if (form) await fireEvent.submit(form);
    const said = [
      container.textContent ?? '',
      ...[...container.querySelectorAll('[aria-label], [title]')].flatMap((element) => [
        element.getAttribute('aria-label'),
        element.getAttribute('title'),
      ]),
    ].join(' ');
    for (const value of defaults) expect(said).not.toContain(value);
    cleanup();
  }
});
