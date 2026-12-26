import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** What a person is doing when they prove who they are. */
export type SignInPurpose = 'sign-in' | 'confirm' | 'link';

/** A way to sign in with a passkey. The application's `onPasskey` calls these addresses. */
export type PasskeySignInMethod = {
  /** Marks the passkey method. */
  kind: 'passkey';
  /** Where the ceremony's options are asked for. */
  optionsAction: string;
  /** Where the ceremony's result is checked. */
  verifyAction: string;
};

/** A way to sign in with a code sent by email. */
export type EmailSignInMethod = {
  /** Marks the emailed-code method. */
  kind: 'email';
  /** Where the address is posted to have a code sent, and posted again to send a new one. */
  startAction: string;
  /** Where the code is posted. */
  verifyAction: string;
  /** Where the form posts to go back and use a different address. */
  restartAction: string;
};

/** A way to sign in through another service. */
export type OAuthSignInMethod = {
  /** Marks a method through another service. */
  kind: 'oauth';
  /** The service's short name, such as `github`. */
  name: string;
  /** The service's name as a person reads it, such as `GitHub`. */
  label: string;
  /** Where signing in through the service starts. `returnTo` is added to its query. */
  href: string;
};

/** A way back in with a recovery code. */
export type RecoverySignInMethod = {
  /** Marks the recovery-code method. */
  kind: 'recovery';
  /** Where the recovery code is posted. */
  action: string;
};

/** One way to sign in, with the addresses for the current purpose. */
export type SignInMethod =
  PasskeySignInMethod | EmailSignInMethod | OAuthSignInMethod | RecoverySignInMethod;

/** Why the last try did not work. */
export type SignInError =
  | 'invalid-code'
  | 'expired'
  | 'wait'
  | 'refused'
  | 'use-existing-method'
  | 'provider-failed'
  | 'passkey-failed'
  | 'recent-sign-in-required'
  | 'last-way-in';

/** Where a sign-in stands, as the server reports it. */
export type SignInAttempt = {
  /** What the person is doing. */
  purpose: SignInPurpose;
  /** `email-code` once a code has been sent. */
  step: 'start' | 'email-code';
  /** The address the code was sent to. */
  email?: string;
  /** Why the last try did not work. */
  error?: SignInError;
  /** When a person may try again, as an ISO 8601 time. Comes with `error: 'wait'`. */
  retryAt?: string;
};

/** How a passkey ceremony was asked for: in the background on arrival, or by the button. */
export type PasskeyRequest = 'autofill' | 'button';

/** Cinder-specific props of SignInForm, used by the schema generator. */
export type SignInFormSchemaProps = {
  /** The ways to sign in, with their addresses. */
  methods: SignInMethod[];
  /** Where the sign-in stands. */
  attempt: SignInAttempt;
  /** Where to send the person afterwards. Every form and link sends it. */
  returnTo?: string;
  /** Heading level of the title. @default 2 */
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  /** Replaces the title, which otherwise follows the purpose. */
  title?: string;
  /** Label of the email field. @default "Email address" */
  emailLabel?: string;
  /** Replaces the label of the button that sends the first code. */
  emailSubmitLabel?: string;
  /** Replaces the label of the passkey button. */
  passkeyLabel?: string;
  /** Label of the disclosure that holds the recovery code form. @default "Use a recovery code" */
  recoveryTriggerLabel?: string;
  /** Label of the recovery code field. @default "Recovery code" */
  recoveryCodeLabel?: string;
  /** Replaces the label of the button that sends the recovery code. */
  recoverySubmitLabel?: string;
  /** The words before the address a code was sent to. @default "We sent a code to" */
  codeSentLabel?: string;
  /** Label of the code field. @default "Code" */
  codeLabel?: string;
  /** Replaces the label of the button that checks the code. */
  verifyLabel?: string;
  /** Replaces the label of the button that sends a new code. */
  resendLabel?: string;
  /** Replaces the label of the button that goes back to enter another address. */
  changeAddressLabel?: string;
  /** The word between the email form and the other methods. @default "or" */
  dividerLabel?: string;
  /** Spoken while a form is being sent. @default "Submitting" */
  loadingStatus?: string;
  /** Replaces error messages, by `error`. `wait` here is the one used without a `retryAt`. */
  errorMessages?: Partial<Record<SignInError, string>>;
};

/** Props for the SignInForm component. */
export type SignInFormProps = Omit<
  HTMLAttributes<HTMLElement>,
  'class' | 'children' | 'title' | 'onsubmit'
> &
  SignInFormSchemaProps & {
    /**
     * Runs the passkey ceremony, which the component never does itself. It is called once with
     * `'autofill'` when the form first shows its start step with a passkey method, and with
     * `'button'` for each press. While a returned promise is pending the button shows as busy and
     * ignores presses.
     */
    onPasskey?: (request: PasskeyRequest) => unknown;
    /** The label of a service's link. Receives the service's `label`. */
    oauthLabel?: (provider: string) => string;
    /** The `wait` message, given the time a person may try again. */
    waitMessage?: (time: string) => string;
    /** A logo for a service's link. Cinder ships none. */
    providerIcon?: Snippet<[OAuthSignInMethod]>;
    /** Additional class merged onto the root element. */
    class?: string;
  };
