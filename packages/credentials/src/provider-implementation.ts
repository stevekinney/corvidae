/**
 * What a sign-in service needs from a provider, and the types both share. Applications import the
 * public ones from `@lostgradient/credentials/providers`; this module is not an entry.
 */

/** The account a provider proved, in the same form for every provider. */
export type Identity = {
  /** The issuer's address. It is stored with the account. */
  provider: string;
  /** The account's id at that issuer, 1 to 255 characters, exactly as it was given. Equal ids at two issuers are two accounts. */
  accountId: string;
  /**
   * The person's address, normalized, when the provider is trusted for it and calls it verified.
   * It never identifies anybody and never joins two accounts.
   */
  email?: string;
  /** Whether `email` is there. */
  emailVerified: boolean;
};

/**
 * What GitHub answered about the person's email address, when `github()` was asked to read it:
 * their primary address, which GitHub has verified; `none`, because they have no such address or
 * did not grant `user:email`; or `unreadable`, because the request failed.
 */
export type GithubEmail =
  { status: 'verified'; address: string } | { status: 'none' } | { status: 'unreadable' };

/**
 * What `github()` tells the application about the person, beside their identity. The package
 * stores none of it, and none of it identifies anybody: never match or join accounts by it.
 */
export type GithubContact = {
  /**
   * The account's GitHub username at this sign-in, for display only: a login can be changed and
   * then taken by somebody else. Left out when GitHub sends no non-empty string of at most 255
   * characters.
   */
  login?: string;
  /** The person's email address, there only with `github({ email: true })`. */
  email?: GithubEmail;
};

/** The secrets of one sign-in, which the service keeps until the callback. */
export type SignInAttempt = { state: string; nonce: string; verifier: string };

/** A verified sign-in. `contact` is for the application only and never part of the identity. */
export type SignedIn = { identity: Identity; contact?: GithubContact };

export type ProviderImplementation = {
  /** The provider's name on a button. */
  label: string;
  /** Where the browser goes to sign in. */
  authorizationUrl(attempt: SignInAttempt, redirectUri: string): Promise<URL>;
  /** Verifies the callback, whose address is the registered one, or rejects. */
  identify(callback: URL, attempt: SignInAttempt): Promise<SignedIn>;
};

export const providerImplementation = Symbol('provider');

/** A way to sign in, made by `google()`, `github()`, `oidc()` or `oauth2()`. */
export type Provider = {
  /** The implementation, under a key only this package can write. */
  readonly [providerImplementation]: ProviderImplementation;
};

/** Whether `url` is `https:`, or `http:` on this machine's own loopback address. */
export const isSecureOrLoopback = (url: URL): boolean =>
  url.protocol === 'https:' ||
  (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
