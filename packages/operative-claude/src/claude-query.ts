/** The part of the Claude Agent SDK's `query` this package uses. The host passes the real one in. */

/** A running query. */
export interface ClaudeQueryHandle extends AsyncIterable<unknown> {
  /** Resolves with what the binary reported when it initialized. */
  initializationResult(): Promise<unknown>;
  /** Ends the query and its process. */
  close(): void;
}

/** The SDK's `query` function. */
export type ClaudeQuery = (input: {
  /** A streaming prompt, so it can be held back until the credential source is known. */
  readonly prompt: AsyncIterable<unknown>;
  /** The options passed to the SDK. */
  readonly options: Record<string, unknown>;
}) => ClaudeQueryHandle;
