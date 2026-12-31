/// <reference lib="dom" />
/**
 * COR-3536: hydrating SignInForm's server HTML enables the passkey button, asks for a passkey once
 * and keeps the controls the server drew.
 */
import { expect, mock, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  renderSvelteOnServer,
  requiredInstance,
  setupHappyDom,
} from '@lostgradient/testing';

import type { SignInAttempt, SignInMethod } from './sign-in-form.types.ts';

setupHappyDom();

const { default: SignInForm } = await import('./sign-in-form.svelte');

const methods: SignInMethod[] = [
  {
    kind: 'email',
    startAction: '/auth/email',
    verifyAction: '/auth/email/verify',
    restartAction: '/auth/email/restart',
  },
  { kind: 'passkey', optionsAction: '/auth/passkey/options', verifyAction: '/auth/passkey/verify' },
  { kind: 'oauth', name: 'github', label: 'GitHub', href: '/auth/sign-in/github' },
];
const attempt: SignInAttempt = { purpose: 'sign-in', step: 'start' };
// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const html = await renderSvelteOnServer(
  new URL('./sign-in-form.svelte', import.meta.url).pathname,
  { methods, attempt },
);

const typedProps = {
  methods: [...methods, { kind: 'recovery', action: '/auth/recovery' } satisfies SignInMethod],
  attempt: { ...attempt, email: 'ada@example.com' },
};
const typedHtml = await renderSvelteOnServer(
  new URL('./sign-in-form.svelte', import.meta.url).pathname,
  typedProps,
);

const refusedProps = { methods, attempt: { ...attempt, error: 'refused' as const } };
const refusedHtml = await renderSvelteOnServer(
  new URL('./sign-in-form.svelte', import.meta.url).pathname,
  refusedProps,
);

test('hydration keeps the served alert and puts focus on it', async () => {
  let served: Element | null = null;
  const hydrated = hydrateServerHtml(SignInForm, refusedHtml, refusedProps, (container) => {
    served = container.querySelector('[role="alert"].cinder-alert');
  });
  await tick();
  try {
    const alert = requiredInstance(served, HTMLElement);
    expect(alert.getAttribute('tabindex')).toBe('-1');
    expect(alert.isConnected).toBe(true);
    expect(document.activeElement === alert).toBe(true);
    expect(hydrated.warnings).toEqual([]);
  } finally {
    await hydrated.cleanup();
  }
});

test('hydration leaves focus in a field a person is already typing in', async () => {
  const hydrated = hydrateServerHtml(SignInForm, refusedHtml, refusedProps, (container) => {
    requiredInstance(container.querySelector('input[name="email"]'), HTMLInputElement).focus();
  });
  await tick();
  try {
    expect(document.activeElement?.getAttribute('name')).toBe('email');
  } finally {
    await hydrated.cleanup();
  }
});

test('hydration keeps what was typed into the server HTML, over a supplied address', async () => {
  const field = (name: string) =>
    requiredInstance(document.querySelector(`input[name="${name}"]`), HTMLInputElement);
  const hydrated = hydrateServerHtml(SignInForm, typedHtml, typedProps, (container) => {
    document.body.append(container);
    field('email').value = 'grace@example.com';
    field('code').value = 'abcd-efgh';
  });
  await tick();
  try {
    expect(field('email').value).toBe('grace@example.com');
    expect(field('code').value).toBe('abcd-efgh');
  } finally {
    await hydrated.cleanup();
  }
});

test('hydration enables the passkey button and asks for a passkey once (AC7)', async () => {
  const onPasskey = mock();
  let served: boolean | undefined;
  const passkeyButton = () =>
    requiredInstance(
      [...document.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Sign in with a passkey'),
      ) ?? null,
      HTMLButtonElement,
    );
  const hydrated = hydrateServerHtml(
    SignInForm,
    html,
    { methods, attempt, onPasskey },
    (container) => {
      document.body.append(container);
      served = passkeyButton().disabled;
    },
  );
  await tick();
  try {
    expect(served).toBe(true);
    expect(passkeyButton().disabled).toBe(false);
    expect(document.querySelector('input[type="email"]')).not.toBeNull();
    expect(document.querySelector('a')?.getAttribute('href')).toBe('/auth/sign-in/github');
    expect(onPasskey.mock.calls).toEqual([['autofill']]);
  } finally {
    await hydrated.cleanup();
  }
});
