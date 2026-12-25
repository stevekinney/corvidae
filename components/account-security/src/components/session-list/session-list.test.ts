/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import type { SessionSummary } from './session-list.types.ts';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: SessionList } = await import('./session-list.svelte');

afterEach(() => cleanup());

const at = '2025-04-04T12:00:00.000Z';
const SESSIONS: SessionSummary[] = [
  {
    id: 's-1',
    method: 'passkey',
    label: 'Firefox on Linux',
    place: 'Denver',
    lastActiveAt: at,
    current: true,
  },
  {
    id: 's-2',
    method: 'oauth',
    provider: 'https://github.com',
    providerLabel: 'GitHub',
    label: 'Safari on iPhone',
    lastActiveAt: at,
    current: false,
  },
  {
    id: 's-3',
    method: 'oauth',
    provider: 'https://accounts.example.com',
    label: 'Chrome on Windows',
    lastActiveAt: at,
    current: false,
  },
  {
    id: 's-4',
    method: 'email-code',
    provider: 'email',
    label: '',
    lastActiveAt: at,
    current: false,
  },
];
const BASE = { sessions: SESSIONS, endAction: '/auth/sessions/end' };

const rows = (container: HTMLElement) => [
  ...container.querySelectorAll('li.cinder-session-list__row'),
];
const said = (row: Element) => row.textContent.replaceAll(/\s+/gu, ' ');
const posted = (form: HTMLFormElement) =>
  [...form.querySelectorAll('input')].map((input) => `${input.name}=${input.value}`).join('&');

test('shows each session: label, place, method, provider and last use (AC12)', () => {
  const { container } = render(SessionList, BASE);
  const [first, github, issuer, email] = rows(container);
  expect(said(first!)).toContain('Firefox on Linux');
  expect(said(first!)).toContain('Signed in with a passkey');
  expect(said(first!)).toContain('Denver');
  expect(said(github!)).toContain('Signed in with GitHub');
  expect(said(github!)).not.toContain('github.com');
  expect(said(issuer!)).toContain('Signed in with https://accounts.example.com');
  expect(said(email!)).toContain('Signed in with an email code');
  expect(said(email!)).toContain('Unnamed device');
  for (const row of rows(container)) {
    expect(said(row)).toContain('Last active');
    expect(row.querySelector('time')?.getAttribute('datetime')).toBe(at);
  }
});

test('an issuer address may break after its separators, never inside a word', () => {
  const provider = 'https://accounts.example-idp.com/tenant';
  const { container } = render(SessionList, {
    endAction: '/auth/sessions/end',
    sessions: [
      {
        id: 'issuer',
        method: 'oauth',
        label: 'Tablet',
        provider,
        lastActiveAt: '2026-03-02T17:00:00Z',
        current: true,
      },
    ],
  });
  const issuer = container.querySelector('.cinder-session-list__issuer')!;
  expect(issuer.textContent).toBe(provider);
  const prefixes = [...issuer.querySelectorAll('wbr')].map((hint) => {
    const range = document.createRange();
    range.setStart(issuer, 0);
    range.setEndBefore(hint);
    return range.toString();
  });
  expect(prefixes).toEqual([
    'https://',
    'https://accounts.',
    'https://accounts.example-',
    'https://accounts.example-idp.',
    'https://accounts.example-idp.com/',
  ]);
});

test('marks the current session and lets every other one be ended (AC13)', () => {
  const { container } = render(SessionList, { ...BASE, returnTo: '/settings' });
  const [current, ...others] = rows(container);
  expect(said(current!)).toMatch(/current/iu);
  expect(current!.querySelector('form, button')).toBeNull();
  expect(others.map((row) => posted(row.querySelector('form')!))).toEqual(
    ['s-2', 's-3', 's-4'].map((id) => `id=${id}&returnTo=/settings`),
  );
  const forms = [...container.querySelectorAll('form')];
  expect(forms.every((form) => form.getAttribute('action') === '/auth/sessions/end')).toBe(true);
  expect(forms.filter((form) => posted(form).startsWith('scope=')).map(posted)).toEqual([
    'scope=others&returnTo=/settings',
  ]);
});

test('offers nothing to end when the only session is this one', () => {
  const { container } = render(SessionList, { ...BASE, sessions: [SESSIONS[0]!] });
  expect(container.querySelector('form')).toBeNull();
});

test('announces the error and the result (AC14)', () => {
  const { container } = render(SessionList, {
    ...BASE,
    error: 'Could not end it.',
    status: 'Session ended.',
  });
  expect(screen.getByRole('alert').textContent).toContain('Could not end it.');
  expect(
    container.querySelector('.cinder-session-list__status[role="status"]')?.textContent,
  ).toContain('Session ended.');
});

test('draws one empty state', () => {
  const { container } = render(SessionList, { ...BASE, sessions: [] });
  expect(container.querySelectorAll('.cinder-empty-state')).toHaveLength(1);
  expect(container.querySelector('ul, form')).toBeNull();
});

test('replaces every default string through props (AC18)', async () => {
  const replaced = {
    label: 'T1',
    currentLabel: 'T2',
    unnamedLabel: 'T3',
    lastActiveLabel: 'T4',
    endLabel: () => 'T5',
    endOthersLabel: 'T6',
    passkeyMethodLabel: 'T7',
    emailCodeMethodLabel: 'T8',
    recoveryCodeMethodLabel: 'T9',
    oauthMethodLabel: 'T10',
    linkedAccountLabel: 'T11',
    otherMethodLabel: () => 'T12',
    emptyTitle: 'T13',
    emptyDescription: 'T14',
    loadingStatus: 'T15',
  };
  const defaults = [
    'Sessions',
    'Current',
    'Unnamed',
    'Last active',
    'End session',
    'End all',
    'Signed in',
    'linked account',
    'No sessions',
    'appear here',
    'Ending',
  ];
  const extra: SessionSummary[] = [
    { id: 's-5', method: 'recovery-code', label: 'A', lastActiveAt: at, current: false },
    { id: 's-6', method: 'oauth', label: 'B', lastActiveAt: at, current: false },
    { id: 's-7', method: 'device-code', label: 'C', lastActiveAt: at, current: false },
  ];
  for (const sessions of [[...SESSIONS, ...extra], []]) {
    const { container } = render(SessionList, { ...BASE, sessions, ...replaced });
    const form = container.querySelector('form');
    if (form) await fireEvent.submit(form);
    const text = [
      container.textContent ?? '',
      ...[...container.querySelectorAll('[aria-label], [title]')].flatMap((element) => [
        element.getAttribute('aria-label'),
        element.getAttribute('title'),
      ]),
    ].join(' ');
    for (const value of defaults) expect(text).not.toContain(value);
    cleanup();
  }
});
