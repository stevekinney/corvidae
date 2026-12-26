/// <reference lib="dom" />

import { describe, expect, test } from 'bun:test';

import {
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

import type { SignInAttempt, SignInMethod } from './sign-in-form.types.ts';

setupHappyDom();

const ALL: SignInMethod[] = [
  {
    kind: 'email',
    startAction: '/auth/email',
    verifyAction: '/auth/email/verify',
    restartAction: '/auth/email/restart',
  },
  { kind: 'passkey', optionsAction: '/auth/options', verifyAction: '/auth/verify' },
  { kind: 'oauth', name: 'github', label: 'GitHub', href: '/auth/sign-in/github' },
  { kind: 'recovery', action: '/auth/recovery' },
];
const START: SignInAttempt = { purpose: 'sign-in', step: 'start' };

const SOURCE = new URL('./sign-in-form.svelte', import.meta.url).pathname;
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
await prepareSvelteServerSource(SOURCE);
const serverHtml = parse(await renderSvelteOnServer(SOURCE, { methods: ALL, attempt: START }));
const serverWaitHtml = parse(
  await renderSvelteOnServer(SOURCE, {
    methods: ALL,
    attempt: { ...START, error: 'wait', retryAt: '2027-03-03T15:40:00.000Z' },
  }),
);

describe('server HTML (AC5, AC7, AC8)', () => {
  test('the passkey button is disabled', () => {
    const button = [...serverHtml.querySelectorAll('button')].find((candidate) =>
      candidate.textContent?.includes('Sign in with a passkey'),
    )!;
    expect(button.disabled).toBe(true);
  });

  test('the other controls are there', () => {
    expect(
      [...serverHtml.querySelectorAll('form')].map((form) => form.getAttribute('action')),
    ).toEqual(['/auth/email', '/auth/recovery']);
    expect([...serverHtml.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/auth/sign-in/github',
    ]);
  });

  test('the email field offers passkeys', () => {
    expect(serverHtml.querySelector('input[type="email"]')?.getAttribute('autocomplete')).toBe(
      'username webauthn',
    );
  });

  test('the wait is said in UTC', () => {
    expect(serverWaitHtml.querySelector('[role="alert"]')?.textContent).toMatch(
      /Try again after Mar 3(?:,| at) 3:40\sPM UTC\./u,
    );
  });
});
