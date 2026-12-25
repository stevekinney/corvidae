/**
 * What a failed run said, in the few words a row has room for. Shared by the Runs list and
 * Schedules, so a row never prints an error's JSON.
 */

import { CHAT_COPY } from '~/src/application/copy/chat.ts';

/** How the Bureau words a failed agent step around its cause, when it has one. */
const AGENT_STEP_FAILURE =
  /^Agent "[^"]*" (?:failed|was aborted) \(finish reason "([^"]*)"\)(?::([\s\S]*))?$/;

/** What an agent step's failure says without that wrapper: its cause, or why the agent finished. */
function withoutAgentWrapper(said: string): string {
  const [, reason = '', cause = ''] = AGENT_STEP_FAILURE.exec(said.trim()) ?? [];
  if (cause.trim() !== '') return cause.trim();
  const reasons: Readonly<Record<string, string>> = CHAT_COPY.stopReasons;
  return Object.hasOwn(reasons, reason) ? (reasons[reason] ?? said) : said;
}

/** The `message` of an error object, or of the `cause` it names, when it has one. */
function messageOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const cause: unknown = Reflect.get(value, 'cause');
  const inner = messageOf(cause);
  if (inner !== undefined) return inner;
  const message: unknown = Reflect.get(value, 'message');
  return typeof message === 'string' && message !== '' ? message : undefined;
}

/** What {@link oneLine} keeps. */
export type OneLineOptions = {
  /** Keep the detail in parentheses at the end: "GitHub didn’t answer (HTTP 503)". */
  readonly keepParenthetical?: boolean;
};

/**
 * What a failed run said, in the few words a row has room for: the cause an agent run wraps in its
 * own message (`Agent "assistant" failed (…): {"cause":{"message":"GitHub didn’t answer (HTTP
 * 503)"}}`), without the name of the error class in front of it or, unless `keepParenthetical`,
 * the detail in parentheses behind it ("GitHub didn’t answer"). The run's own page says all of it.
 */
export function oneLine(message: string, options: OneLineOptions = {}): string {
  const braces = message.indexOf('{');
  let said = message;
  if (braces >= 0) {
    try {
      said = messageOf(JSON.parse(message.slice(braces))) ?? message.slice(0, braces);
    } catch {
      // What follows the brace is not JSON, so the message is read as it stands.
    }
  }
  const first =
    withoutAgentWrapper(said)
      .split('\n')
      .find((line) => line.trim() !== '') ?? '';
  const named = first.replace(/^\s*[A-Za-z]*Error:\s*/, '');
  return (
    options.keepParenthetical === true ? named : named.replace(/\s*\([^()]*\)\s*$/, '')
  ).trim();
}
