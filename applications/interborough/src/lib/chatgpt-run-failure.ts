/** Public run messages saved by the ChatGPT provider after a known plan failure. */
export const CHATGPT_RUN_FAILURE = {
  'usage-limit': 'Your ChatGPT plan reached its usage limit',
  'not-eligible': 'This ChatGPT account can’t be used for agent runs',
  'sign-in-again': 'Your ChatGPT sign-in expired',
} as const;

export type ChatgptRunFailure = keyof typeof CHATGPT_RUN_FAILURE;

export function chatgptRunFailure(message: string | undefined): ChatgptRunFailure | undefined {
  if (message === CHATGPT_RUN_FAILURE['usage-limit']) return 'usage-limit';
  if (message === CHATGPT_RUN_FAILURE['not-eligible']) return 'not-eligible';
  if (message === CHATGPT_RUN_FAILURE['sign-in-again']) return 'sign-in-again';
  return undefined;
}
