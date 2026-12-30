/** Public run messages saved by the ChatGPT provider after a known plan failure. */
export const CHATGPT_RUN_FAILURE = {
  'usage-limit': 'Your ChatGPT plan reached its usage limit',
  'not-eligible': 'This ChatGPT account can’t be used for agent runs',
  'sign-in-again': 'Your ChatGPT sign-in expired',
  'try-again': 'Your ChatGPT plan could not be checked just now. Try again.',
} as const;

/** Recognized ChatGPT plan failures with dedicated presentation. */
export type ChatgptRunFailure = keyof typeof CHATGPT_RUN_FAILURE;

/** Task summaries can hold a serialized AgentRunError. Read only its public message. */
export function messageOfRunReason(reason: string): string {
  if (!reason.startsWith('{')) return reason;
  try {
    const envelope: unknown = JSON.parse(reason);
    if (
      typeof envelope === 'object' &&
      envelope !== null &&
      'message' in envelope &&
      typeof envelope.message === 'string' &&
      envelope.message !== ''
    )
      return envelope.message;
  } catch {
    // Not an envelope: the words are the run's own.
  }
  return reason;
}

/** The ChatGPT plan failure a run's reason names, or undefined when it names none. */
export function chatgptRunFailure(reason: string | undefined): ChatgptRunFailure | undefined {
  const message = reason === undefined ? undefined : messageOfRunReason(reason);
  if (message === CHATGPT_RUN_FAILURE['usage-limit']) return 'usage-limit';
  if (message === CHATGPT_RUN_FAILURE['not-eligible']) return 'not-eligible';
  if (message === CHATGPT_RUN_FAILURE['sign-in-again']) return 'sign-in-again';
  if (message === CHATGPT_RUN_FAILURE['try-again']) return 'try-again';
  return undefined;
}

/** Only the known plan failures replace the host's general run error copy. */
export function chatgptRunFailureTitle(reason: string): string {
  const planFailure = chatgptRunFailure(reason);
  return planFailure === undefined ? reason : CHATGPT_RUN_FAILURE[planFailure];
}
