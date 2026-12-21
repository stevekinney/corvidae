/** The base of every error this package raises on purpose, so a caller can tell them from its own. */
export class CodexAppServerError extends Error {
  override name = 'CodexAppServerError';
}

/** The Codex binary could not be started because it is not on the child's `PATH`. */
export class CodexBinaryNotFoundError extends CodexAppServerError {
  override name = 'CodexBinaryNotFoundError';
  constructor(
    readonly executable: string,
    readonly requiredVersion: string,
    options?: ErrorOptions,
  ) {
    super(
      `The Codex binary "${executable}" was not found. This client requires Codex ${requiredVersion} or newer.`,
      options,
    );
  }
}

/** The binary is older than the pinned release, or reports a version this client cannot read. */
export class CodexVersionError extends CodexAppServerError {
  override name = 'CodexVersionError';
  constructor(
    readonly requiredVersion: string,
    readonly actualVersion: string | undefined,
    readonly userAgent: string,
  ) {
    super(
      actualVersion === undefined
        ? `Could not read a Codex version from "${userAgent}". This client requires Codex ${requiredVersion} or newer.`
        : `Codex ${actualVersion} is older than the pinned release. This client requires Codex ${requiredVersion} or newer.`,
    );
  }
}

/** The caller closed the client, so every pending request and open item sequence ended with this. */
export class CodexClientClosedError extends CodexAppServerError {
  override name = 'CodexClientClosedError';
  constructor() {
    super('The Codex App Server client was closed.');
  }
}

/** The child process ended, or its output closed, while the client still needed it. */
export class CodexProcessExitedError extends CodexAppServerError {
  override name = 'CodexProcessExitedError';
  constructor(
    readonly exitCode: number | null,
    readonly signal: string | null,
    readonly standardErrorTail: string,
  ) {
    super(
      `The Codex App Server process ended (${signal === null ? `exit code ${exitCode}` : `signal ${signal}`}).` +
        (standardErrorTail === '' ? '' : ` Standard error ended with: ${standardErrorTail}`),
    );
  }
}

/** One line from the child was longer than the configured limit, so the stream can no longer be trusted. */
export class CodexLineLimitError extends CodexAppServerError {
  override name = 'CodexLineLimitError';
  constructor(readonly limit: number) {
    super(`A line from the Codex App Server was longer than the limit of ${limit} bytes.`);
  }
}

/** The server answered a request with a JSON-RPC error. */
export class CodexRequestError extends CodexAppServerError {
  override name = 'CodexRequestError';
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(`${method} failed with ${code}: ${message}`);
  }
}

/**
 * A host helper refused to start work before it spawned anything: the executable is missing or
 * not the pinned release, the account or billing mode changed, or the host is disconnecting.
 * The message never carries a credential.
 */
export class CodexHostUnavailableError extends CodexAppServerError {
  override name = 'CodexHostUnavailableError';
  constructor(
    readonly reason:
      | 'executable-missing'
      | 'version-mismatch'
      | 'identity-changed'
      | 'unavailable'
      | 'disconnecting'
      | 'turns-active'
      | 'home-in-use',
    message: string,
  ) {
    super(message);
  }
}

/** The client could not complete its start-up handshake. */
export class CodexStartError extends CodexAppServerError {
  override name = 'CodexStartError';
}

/** The credential's token function failed or returned something that is no token. No child was started. */
export class CodexCredentialError extends CodexAppServerError {
  override name = 'CodexCredentialError';
}

/** A request got no answer within its time limit. Its late response, if any, is dropped. */
export class CodexRequestTimeoutError extends CodexAppServerError {
  override name = 'CodexRequestTimeoutError';
  constructor(
    readonly method: string,
    readonly timeoutMilliseconds: number,
  ) {
    super(`${method} was not answered within ${timeoutMilliseconds} milliseconds.`);
  }
}

/** `restart` replaced the child this request or turn was waiting on. The thread handle still works. */
export class CodexRestartedError extends CodexAppServerError {
  override name = 'CodexRestartedError';
  constructor() {
    super('The Codex App Server was restarted while this request or turn was in flight.');
  }
}
