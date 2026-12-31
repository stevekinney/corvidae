/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';

import { quietFor, setupHappyDom, waitUntil } from '@lostgradient/testing';

import type {
  SignInAttempt,
  SignInError,
  SignInMethod,
  SignInPurpose,
} from './sign-in-form.types.ts';

// setupHappyDom() MUST run before any `@testing-library/svelte` import.
setupHappyDom();

const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte');
const { default: SignInForm } = await import('./sign-in-form.svelte');

const EMAIL: SignInMethod = {
  kind: 'email',
  startAction: '/auth/email',
  verifyAction: '/auth/email/verify',
  restartAction: '/auth/email/restart',
};
const PASSKEY: SignInMethod = {
  kind: 'passkey',
  optionsAction: '/auth/passkey/options',
  verifyAction: '/auth/passkey/verify',
};
const GITHUB: SignInMethod = {
  kind: 'oauth',
  name: 'github',
  label: 'GitHub',
  href: '/auth/sign-in/github',
};
const RECOVERY: SignInMethod = { kind: 'recovery', action: '/auth/recovery' };
const ALL: SignInMethod[] = [EMAIL, PASSKEY, GITHUB, RECOVERY];
const START: SignInAttempt = { purpose: 'sign-in', step: 'start' };
const CODE: SignInAttempt = { purpose: 'sign-in', step: 'email-code', email: 'ada@example.com' };

afterEach(() => cleanup());

const actions = (root: ParentNode) =>
  [...root.querySelectorAll('form')].map((form) => form.getAttribute('action'));
const links = (root: ParentNode) =>
  [...root.querySelectorAll('a')].map((link) => link.getAttribute('href'));
const submitButtons = (root: ParentNode) => [...root.querySelectorAll('button[type="submit"]')];
const hiddenValue = (form: Element, name: string) =>
  form.querySelector(`input[type="hidden"][name="${name}"]`)?.getAttribute('value');

describe('the controls of each method (AC3)', () => {
  const cases = [
    { method: EMAIL, forms: ['/auth/email'], hrefs: [], buttons: ['Email me a code'] },
    { method: PASSKEY, forms: [], hrefs: [], buttons: ['Sign in with a passkey'] },
    { method: GITHUB, forms: [], hrefs: ['/auth/sign-in/github'], buttons: [] },
    { method: RECOVERY, forms: ['/auth/recovery'], hrefs: [], buttons: ['Use recovery code'] },
  ];

  test.each(cases)('$method.kind alone', ({ method, forms, hrefs, buttons }) => {
    const { container } = render(SignInForm, { methods: [method], attempt: START });
    expect(actions(container)).toEqual(forms);
    expect(links(container)).toEqual(hrefs);
    expect(
      [...container.querySelectorAll('button')].map((button) => button.textContent?.trim()),
    ).toEqual(buttons);
    expect(container.querySelector('input[type="email"]') !== null).toBe(method.kind === 'email');
    expect(container.querySelector('input[name="code"]') !== null).toBe(method.kind === 'recovery');
  });

  test('a link carries returnTo after the address from the method', () => {
    render(SignInForm, {
      methods: [{ ...GITHUB, href: '/auth/sign-in/github?prompt=login' }, EMAIL],
      attempt: START,
      returnTo: '/settings?tab=a b',
    });
    expect(screen.getByRole('link').getAttribute('href')).toBe(
      '/auth/sign-in/github?prompt=login&returnTo=%2Fsettings%3Ftab%3Da+b',
    );
  });

  test.each([
    ['/auth/sign-in/github?returnTo=/old&prompt=a%20b#top', '?prompt=a%20b&returnTo=%2Fnew#top'],
    ['/auth/sign-in/github?returnTo=/old&returnTo=/older', '?returnTo=%2Fnew'],
    ['github?return%54o=/old', '?returnTo=%2Fnew'],
  ])('a link whose address already has a returnTo sends one, ours: %s', (href, tail) => {
    render(SignInForm, {
      methods: [{ ...GITHUB, href }],
      attempt: START,
      returnTo: '/new',
    });
    expect(screen.getByRole('link').getAttribute('href')).toBe(`${href.split('?')[0]}${tail}`);
  });

  test('every form sends returnTo', () => {
    const { container } = render(SignInForm, {
      methods: ALL,
      attempt: START,
      returnTo: '/settings',
    });
    const forms = [...container.querySelectorAll('form')];
    expect(forms.map((form) => hiddenValue(form, 'returnTo'))).toEqual(['/settings', '/settings']);
  });
});

describe('purpose (AC4)', () => {
  test.each([START, CODE])('the email and code forms of the $step step send it', (attempt) => {
    const { container } = render(SignInForm, {
      methods: ALL,
      attempt: { ...attempt, purpose: 'confirm' },
    });
    const forms = [...container.querySelectorAll('form')].filter((form) =>
      form.getAttribute('action')?.startsWith('/auth/email'),
    );
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(hiddenValue(form, 'purpose')).toBe('confirm');
  });

  test.each([START, CODE])('confirm is said by the $step step, sign-in is not', (attempt) => {
    for (const purpose of ['confirm', 'sign-in'] as const) {
      const { container } = render(SignInForm, { methods: ALL, attempt: { ...attempt, purpose } });
      const said = [container.querySelector('h2')!, ...submitButtons(container)].map((element) =>
        element.textContent?.toLowerCase().includes('confirm it’s you'),
      );
      expect(said.length).toBeGreaterThan(2);
      expect(said.every((value) => value === (purpose === 'confirm'))).toBe(true);
      cleanup();
    }
  });
});

const ERRORS: SignInError[] = [
  'invalid-code',
  'expired',
  'wait',
  'refused',
  'use-existing-method',
  'provider-failed',
  'passkey-failed',
  'recent-sign-in-required',
  'last-way-in',
];

/** Every place a message is announced from. */
const announced = (root: ParentNode) =>
  [...root.querySelectorAll('[aria-live], [role="status"], [role="alert"]')]
    .map((element) => element.textContent?.trim() ?? '')
    .filter((text) => text !== '');

describe('errors (AC5, AC14)', () => {
  test.each([START, CODE])('the $step step has nine different announced messages', (attempt) => {
    const messages = ERRORS.map((error) => {
      const { container } = render(SignInForm, {
        methods: ALL,
        attempt: { ...attempt, error, retryAt: '2027-03-03T15:40:00.000Z' },
      });
      const found = announced(container);
      expect(found).toHaveLength(1);
      cleanup();
      return found[0]!;
    });
    expect(new Set(messages).size).toBe(9);
  });

  test('wait names the time from retryAt', () => {
    const retryAt = '2027-03-03T15:40:00.000Z';
    const { container } = render(SignInForm, {
      methods: ALL,
      attempt: { ...START, error: 'wait', retryAt },
    });
    expect(announced(container)[0]).toMatch(/Mar 3(?:,| at) 3:40\sPM/u);
  });

  test.each([
    ['the code field', CODE, 'input[name="code"]'],
    ['the recovery code field', START, 'input[name="code"]'],
  ])('a wrong code marks %s', (_name, attempt, selector) => {
    const { container } = render(SignInForm, {
      methods: ALL,
      attempt: { ...attempt, error: 'invalid-code' },
    });
    const input = container.querySelector(selector)!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const describedBy = input.getAttribute('aria-describedby')!.split(' ');
    expect(
      describedBy.map((id) => container.querySelector(`#${id}`)?.textContent?.trim()),
    ).toContain('That code didn’t work. Check it and try again.');
    expect(container.querySelector('[role="alert"].cinder-alert')).toBeNull();
    expect(container.querySelector('details')?.open ?? true).toBe(true);
  });
});

describe('a name from outside the types', () => {
  // An application written in JavaScript can pass on whatever its server or address said.
  const names = ['constructor', 'toString', '__proto__', 'unknown'];

  test('a wait without a time claims nothing about tries, which may not be the reason', () => {
    const { container } = render(SignInForm, {
      methods: ALL,
      attempt: { ...START, error: 'wait' },
    });
    expect(announced(container)).toEqual(['Wait a while, then try again.']);
  });

  test.each(names)('an error called %s draws no message', (name) => {
    for (const errorMessages of [undefined, { refused: 'No.' }]) {
      const { container } = render(SignInForm, {
        methods: ALL,
        attempt: { ...START, error: name as SignInError },
        ...(errorMessages && { errorMessages }),
      });
      expect(announced(container)).toEqual([]);
      expect(container.querySelectorAll('.cinder-alert')).toHaveLength(0);
      cleanup();
    }
  });

  test.each(names)('a purpose called %s is worded as signing in', (name) => {
    const { container } = render(SignInForm, {
      methods: ALL,
      attempt: { ...START, purpose: name as SignInPurpose },
    });
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('Sign in');
    expect(screen.getByRole('link').textContent?.trim()).toBe('Continue with GitHub');
  });
});

describe('mounted (AC7)', () => {
  test('the passkey button works and the other controls are there', () => {
    const { container } = render(SignInForm, {
      methods: ALL,
      attempt: START,
      onPasskey: () => {},
    });
    const button = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Sign in with a passkey',
    });
    expect(button.disabled).toBe(false);
    expect(actions(container)).toEqual(['/auth/email', '/auth/recovery']);
    expect(links(container)).toEqual(['/auth/sign-in/github']);
  });
});

describe('onPasskey (AC8)', () => {
  test('is called once with autofill on mount, and once per press', async () => {
    const onPasskey = mock();
    render(SignInForm, { methods: ALL, attempt: START, onPasskey });
    expect(onPasskey.mock.calls).toEqual([['autofill']]);
    const button = screen.getByRole('button', { name: 'Sign in with a passkey' });
    await fireEvent.click(button);
    await fireEvent.click(button);
    expect(onPasskey.mock.calls).toEqual([['autofill'], ['button'], ['button']]);
  });

  test('a re-render, a changed attempt and another step never ask again', async () => {
    const onPasskey = mock();
    const { rerender } = render(SignInForm, { methods: ALL, attempt: START, onPasskey });
    await rerender({ methods: [...ALL], attempt: { ...START, error: 'passkey-failed' } });
    await rerender({ attempt: CODE });
    await rerender({ attempt: START, onPasskey: mock() });
    expect(onPasskey.mock.calls).toEqual([['autofill']]);
  });

  test('each form that mounts asks once, a replacement with the same address included', () => {
    const onPasskey = mock();
    render(SignInForm, { methods: ALL, attempt: START, onPasskey });
    cleanup();
    render(SignInForm, { methods: ALL, attempt: { ...START, purpose: 'confirm' }, onPasskey });
    expect(onPasskey.mock.calls).toEqual([['autofill'], ['autofill']]);
  });

  test('is not asked for without a passkey method', () => {
    const onPasskey = mock();
    render(SignInForm, { methods: [EMAIL], attempt: START, onPasskey });
    expect(onPasskey).not.toHaveBeenCalled();
  });

  test('the button ignores a press while the last one is unfinished', async () => {
    const pending = Promise.withResolvers<void>();
    const onPasskey = mock((request: string) =>
      request === 'button' ? pending.promise : undefined,
    );
    render(SignInForm, { methods: ALL, attempt: START, onPasskey });
    const button = screen.getByRole('button', { name: 'Sign in with a passkey' });
    await fireEvent.click(button);
    expect(button.getAttribute('aria-busy')).toBe('true');
    await fireEvent.click(button);
    expect(onPasskey).toHaveBeenCalledTimes(2);
    pending.resolve();
    await quietFor(0);
    expect(button.getAttribute('aria-busy')).not.toBe('true');
  });
});

describe('the code step (AC9, AC14)', () => {
  test('draws eight digits, the address and both ways out', () => {
    const { container } = render(SignInForm, { methods: ALL, attempt: CODE });
    expect(container.querySelectorAll('[data-cinder-pin-segment]')).toHaveLength(8);
    expect(screen.getByText('ada@example.com')).toBeDefined();
    const action = (name: string) =>
      screen.getByRole('button', { name }).closest('form')?.getAttribute('action');
    expect(action('Verify code')).toBe('/auth/email/verify');
    expect(action('Send a new code')).toBe('/auth/email');
    expect(action('Use a different address')).toBe('/auth/email/restart');
    for (const form of container.querySelectorAll('form')) {
      expect(hiddenValue(form, 'email')).toBe('ada@example.com');
      expect(form.getAttribute('method')).toBe('post');
    }
  });

  test('puts focus in the code field when the form moves to it', async () => {
    const { container, rerender } = render(SignInForm, { methods: ALL, attempt: START });
    await rerender({ attempt: CODE });
    const field = container.querySelector('input[name="code"]');
    expect(field?.localName).toBe('input');
    await waitUntil(() => document.activeElement === field, { message: 'focus on the code field' });
  });
});

describe('where focus goes as the form mounts', () => {
  /** What has focus, by the address its form posts to, or its role. */
  const focused = () => {
    const active = document.activeElement;
    return active?.closest('form')?.getAttribute('action') ?? active?.getAttribute('role') ?? null;
  };

  test.each([
    { name: 'no error', attempt: START, methods: ALL, place: null },
    { name: 'the code step', attempt: CODE, methods: ALL, place: '/auth/email/verify' },
    {
      name: 'a wrong emailed code',
      attempt: { ...CODE, error: 'invalid-code' as const },
      methods: ALL,
      place: '/auth/email/verify',
    },
    {
      name: 'a wrong recovery code',
      attempt: { ...START, error: 'invalid-code' as const },
      methods: ALL,
      place: '/auth/recovery',
    },
    {
      name: 'a wrong recovery code and no other method',
      attempt: { ...START, error: 'invalid-code' as const },
      methods: [RECOVERY],
      place: '/auth/recovery',
    },
    {
      name: 'an error no field takes',
      attempt: { ...START, error: 'refused' as const },
      methods: ALL,
      place: 'alert',
    },
    {
      name: 'a wrong code and no field for one',
      attempt: { ...START, error: 'invalid-code' as const },
      methods: [EMAIL],
      place: 'alert',
    },
    {
      name: 'an error no field takes at the code step',
      attempt: { ...CODE, error: 'wait' as const },
      methods: ALL,
      place: 'alert',
    },
  ])('$name: $place', async ({ attempt, methods, place }) => {
    render(SignInForm, { methods: [...methods], attempt });
    // Focus moves after the form's own `tick()`, so a turn of the event loop is past it.
    await quietFor(0);
    expect(focused()).toBe(place);
  });

  test('a mounted form that is given an error leaves focus where it is', async () => {
    const { container, rerender } = render(SignInForm, { methods: ALL, attempt: START });
    container.querySelector<HTMLInputElement>('input[name="email"]')!.focus();
    for (const error of ['refused', 'invalid-code'] as const) {
      await rerender({ attempt: { ...START, error } });
      await quietFor(0);
      expect(focused()).toBe('/auth/email');
    }
  });
});

describe('the divider between the email form and the other methods', () => {
  const dividers = (root: ParentNode) => [...root.querySelectorAll('.cinder-divider')];

  test('says "or", and can say another word', () => {
    const { container } = render(SignInForm, { methods: ALL, attempt: START });
    expect(dividers(container).map((divider) => divider.textContent?.trim())).toEqual(['or']);
    expect(dividers(container)[0]!.previousElementSibling?.getAttribute('action')).toBe(
      '/auth/email',
    );
    cleanup();
    const replaced = render(SignInForm, { methods: ALL, attempt: START, dividerLabel: 'T18' });
    expect(dividers(replaced.container)[0]!.textContent?.trim()).toBe('T18');
  });

  test('stands before an email form that comes last', () => {
    const { container } = render(SignInForm, { methods: [PASSKEY, EMAIL], attempt: START });
    expect(dividers(container)).toHaveLength(1);
    expect(dividers(container)[0]!.nextElementSibling?.getAttribute('action')).toBe('/auth/email');
  });

  test.each([
    { name: 'the email form alone', methods: [EMAIL], attempt: START },
    { name: 'no email form', methods: [PASSKEY, GITHUB, RECOVERY], attempt: START },
    { name: 'the code step', methods: ALL, attempt: CODE },
  ])('is not drawn with $name', ({ methods, attempt }) => {
    const { container } = render(SignInForm, { methods: [...methods], attempt });
    expect(dividers(container)).toHaveLength(0);
  });
});

test('replaces every default string through props (AC18)', async () => {
  const replaced = {
    title: 'T1',
    emailLabel: 'T2',
    emailSubmitLabel: 'T3',
    passkeyLabel: 'T4',
    oauthLabel: () => 'T5',
    recoveryTriggerLabel: 'T6',
    recoveryCodeLabel: 'T7',
    recoverySubmitLabel: 'T8',
    codeSentLabel: 'T9',
    codeLabel: 'T10',
    verifyLabel: 'T11',
    resendLabel: 'T12',
    changeAddressLabel: 'T13',
    loadingStatus: 'T14',
    errorMessages: { refused: 'T15', wait: 'T16' },
    waitMessage: () => 'T17',
  };
  const defaults = [
    'Sign in',
    'Email address',
    'Email me a code',
    'Continue with',
    'recovery code',
    'Recovery code',
    'We sent a code',
    'Code',
    'Verify',
    'Send a new code',
    'different address',
    'Submitting',
    'can’t be used',
    'Too many',
  ];
  const states: SignInAttempt[] = [
    { ...START, error: 'refused' },
    { ...START, error: 'wait' },
    { ...START, error: 'wait', retryAt: '2027-03-03T15:40:00.000Z' },
    CODE,
  ];
  for (const attempt of states) {
    const { container } = render(SignInForm, { methods: ALL, attempt, ...replaced });
    await fireEvent.submit(container.querySelector('form')!);
    const said = [
      container.textContent ?? '',
      ...[...container.querySelectorAll('[aria-label]')].map((element) =>
        element.getAttribute('aria-label'),
      ),
    ].join(' ');
    for (const value of defaults) expect(said).not.toContain(value);
    cleanup();
  }
});
