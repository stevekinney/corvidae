/** The default wording of SignInForm, which follows what the person is doing. */

import type { SignInError, SignInPurpose } from './sign-in-form.types.ts';

type PurposeCopy = {
  title: string;
  emailSubmitLabel: string;
  passkeyLabel: string;
  oauthLabel: (provider: string) => string;
  recoverySubmitLabel: string;
  verifyLabel: string;
  resendLabel: string;
  changeAddressLabel: string;
};

export const PURPOSE_COPY: Record<SignInPurpose, PurposeCopy> = {
  'sign-in': {
    title: 'Sign in',
    emailSubmitLabel: 'Email me a code',
    passkeyLabel: 'Sign in with a passkey',
    oauthLabel: (provider) => `Continue with ${provider}`,
    recoverySubmitLabel: 'Use recovery code',
    verifyLabel: 'Verify code',
    resendLabel: 'Send a new code',
    changeAddressLabel: 'Use a different address',
  },
  confirm: {
    title: 'Confirm it’s you',
    emailSubmitLabel: 'Email me a code to confirm it’s you',
    passkeyLabel: 'Use a passkey to confirm it’s you',
    oauthLabel: (provider) => `Confirm it’s you with ${provider}`,
    recoverySubmitLabel: 'Confirm it’s you with this code',
    verifyLabel: 'Confirm it’s you',
    resendLabel: 'Send a new code to confirm it’s you',
    changeAddressLabel: 'Confirm it’s you with a different address',
  },
  link: {
    title: 'Add a way to sign in',
    emailSubmitLabel: 'Email me a code',
    passkeyLabel: 'Add a passkey',
    oauthLabel: (provider) => `Connect ${provider}`,
    recoverySubmitLabel: 'Use recovery code',
    verifyLabel: 'Add this address',
    resendLabel: 'Send a new code',
    changeAddressLabel: 'Use a different address',
  },
};

export const ERROR_COPY: Record<SignInError, string> = {
  'invalid-code': 'That code didn’t work. Check it and try again.',
  expired: 'That code has expired. Get a new one and try again.',
  wait: 'Too many tries. Wait a while, then try again.',
  refused: 'That account can’t be used here. Try another way.',
  'use-existing-method':
    'That email address already has an account. Sign in the way you did before, then add this way.',
  'provider-failed': 'The other service didn’t finish signing you in. Try again.',
  'passkey-failed': 'That passkey didn’t work. Try again or choose another way.',
  'recent-sign-in-required': 'Sign in again before making that change.',
  'last-way-in': 'That is your only way to sign in. Add another before removing it.',
};

export const WAIT_COPY = (time: string): string => `Too many tries. Try again after ${time}.`;
