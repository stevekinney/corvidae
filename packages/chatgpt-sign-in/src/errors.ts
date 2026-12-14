/** Why a sign-in operation failed. Every code is a fixed word, never text taken from a response. */
export type ChatgptSignInErrorCode =
  | 'state_unknown'
  | 'state_expired'
  | 'authorization_denied'
  | 'code_missing'
  | 'client_mismatch'
  | 'account_mismatch'
  | 'registration_incomplete'
  | 'account_unknown'
  | 'code_rejected'
  | 'sign_in_again'
  | 'retryable'
  | 'configuration'
  | 'response_malformed'
  | 'record_malformed'
  | 'record_version_unsupported'
  | 'id_token_invalid'
  | 'store_conflict'
  | 'store_failed'
  | 'begin_again'
  | 'signed_out'
  | 'listener_timeout'
  | 'listener_aborted'
  | 'listener_closed'
  | 'redirect_port_invalid';

/**
 * A typed failure. The message names the failed step and, for an issuer error, the issuer's error
 * code once it matches a plain lower-case word. It never holds a token, a code or a response body.
 */
export class ChatgptSignInError extends Error {
  readonly code: ChatgptSignInErrorCode;
  /** True when trying the same operation again can succeed without the person signing in again. */
  readonly retryable: boolean;

  /**
   * For `sign_in_again`: why the saved sign-in is unusable (`record_malformed`,
   * `record_version_unsupported` or `signed_out`). Absent when the issuer retired the tokens.
   */
  readonly reason: ChatgptSignInErrorCode | undefined;

  constructor(
    code: ChatgptSignInErrorCode,
    message: string,
    retryable = false,
    details: { cause?: unknown; reason?: ChatgptSignInErrorCode } = {},
  ) {
    super(message, 'cause' in details ? { cause: details.cause } : undefined);
    this.name = 'ChatgptSignInError';
    this.code = code;
    this.retryable = retryable;
    this.reason = details.reason;
  }
}

const issuerErrorCodePattern = /^[a-z][a-z0-9_]{0,63}$/;

/** An issuer error code is shown only when it is a plain word, so a hostile body cannot echo text. */
export function safeIssuerCode(value: unknown): string | undefined {
  return typeof value === 'string' && issuerErrorCodePattern.test(value) ? value : undefined;
}
