import { CodexCredentialError } from './errors.ts';
import type { CodexTurnResult } from './turn.ts';

/**
 * What Codex bills a run to. The host signs in and renews; the client asks `token` once for each
 * child it starts, and puts the answer only in that child's environment.
 */
export interface CodexCredential {
  /** `plan-token` is a ChatGPT plan's access token; `api-key` is an OpenAI API key. */
  readonly kind: 'plan-token' | 'api-key';
  readonly token: () => string | Promise<string>;
}

interface Provider {
  readonly identifier: string;
  readonly name: string;
  readonly variable: string;
}

const REDACTED = '[redacted]';

function providerFor(kind: CodexCredential['kind']): Provider {
  return kind === 'plan-token'
    ? { identifier: 'openai_chatgpt_plan', name: 'ChatGPT plan', variable: 'ACCESS_TOKEN' }
    : { identifier: 'openai_api_key', name: 'OpenAI API key', variable: 'OPENAI_API_KEY' };
}

/** The environment variable the child reads the credential from. */
export function credentialVariable(credential: CodexCredential): string {
  return providerFor(credential.kind).variable;
}

/** The `-c` overrides that make the child bill the credential's variable through a custom provider. */
export function credentialArguments(credential: CodexCredential): string[] {
  const { identifier, name, variable } = providerFor(credential.kind);
  const prefix = `model_providers.${identifier}`;
  const settings = [
    `model_provider=${JSON.stringify(identifier)}`,
    `${prefix}.name=${JSON.stringify(name)}`,
    `${prefix}.base_url=${JSON.stringify('https://api.openai.com/v1')}`,
    `${prefix}.env_key=${JSON.stringify(variable)}`,
    `${prefix}.wire_api=${JSON.stringify('responses')}`,
    `${prefix}.requires_openai_auth=false`,
    `${prefix}.supports_websockets=false`,
  ];
  return settings.flatMap((setting) => ['-c', setting]);
}

/** The keys that `-c` / `--config` arguments set, whichever spelling the command line uses. */
export function configurationKeys(argumentList: readonly string[]): string[] {
  const keys: string[] = [];
  argumentList.forEach((argument, index) => {
    let setting: string | undefined;
    if (argument === '-c' || argument === '--config') setting = argumentList[index + 1];
    else if (argument.startsWith('--config=')) setting = argument.slice('--config='.length);
    else if (argument.startsWith('-c')) setting = argument.slice(2).replace(/^=/, '');
    if (setting === undefined) return;
    const key = (setting.split('=', 1)[0] ?? '').replaceAll(/["'\s]/g, '');
    keys.push(key);
  });
  return keys;
}

/** Checks the options a credential adds to; throws a `TypeError` for one it cannot honour. */
export function assertCredentialOptions(
  credential: unknown,
  extraArguments: readonly string[],
): asserts credential is CodexCredential | undefined {
  if (credential === undefined) return;
  if (typeof credential !== 'object' || credential === null) {
    throw new TypeError('credential must be an object with a kind and a token function.');
  }
  const { kind, token } = credential as { kind?: unknown; token?: unknown };
  if (kind !== 'plan-token' && kind !== 'api-key') {
    throw new TypeError('credential.kind must be "plan-token" or "api-key".');
  }
  if (typeof token !== 'function') {
    throw new TypeError('credential.token must be a function.');
  }
  for (const key of configurationKeys(extraArguments)) {
    if (
      key === 'model_provider' ||
      key === 'model_providers' ||
      key.startsWith('model_providers.')
    ) {
      throw new TypeError(
        'extraArguments must not set model_provider or model_providers.* when a credential is given.',
      );
    }
  }
}

/** Asks the credential's token function; its failure or a token that is no token is a `CodexCredentialError`. */
export async function readToken(credential: CodexCredential): Promise<string> {
  let token: unknown;
  try {
    token = await credential.token();
  } catch (error) {
    throw new CodexCredentialError("The credential's token function failed.", { cause: error });
  }
  // The returned value is never put in a message: it may be a secret of the wrong type.
  if (typeof token !== 'string') {
    throw new CodexCredentialError("The credential's token function did not return a string.");
  }
  if (token === '') {
    throw new CodexCredentialError("The credential's token function returned an empty string.");
  }
  if (token.includes('\0')) {
    throw new CodexCredentialError("The credential's token cannot go into an environment.");
  }
  return token;
}

/** Replaces one secret with `[redacted]`, in whole strings or in a stream that may split it. */
export class Redactor {
  readonly #secret: string;
  #carry = '';

  constructor(secret: string) {
    this.#secret = secret;
  }

  redact(text: string): string {
    return text.replaceAll(this.#secret, REDACTED);
  }

  /**
   * Redacts every string inside a plain value, at any depth; anything that is not JSON-shaped
   * passes unchanged. A value met again (a cycle or a shared part) maps to the same copy.
   */
  redactValue<Value>(value: Value, copies = new Map<object, unknown>()): Value {
    if (typeof value === 'string') return this.redact(value) as Value;
    if (typeof value !== 'object' || value === null) return value;
    const seen = copies.get(value);
    if (seen !== undefined) return seen as Value;
    if (Array.isArray(value)) {
      const items: unknown[] = [];
      copies.set(value, items);
      for (const item of value as unknown[]) items.push(this.redactValue(item, copies));
      return items as Value;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const copy: Record<string, unknown> = {};
    copies.set(value, copy);
    for (const [key, item] of Object.entries(value)) copy[key] = this.redactValue(item, copies);
    return copy as Value;
  }

  /** Takes the next piece of a stream and returns what is safe to show; a possible token start waits. */
  push(text: string): string {
    const combined = this.redact(this.#carry + text);
    let held = 0;
    for (let length = Math.min(this.#secret.length - 1, combined.length); length > 0; length -= 1) {
      if (combined.endsWith(this.#secret.slice(0, length))) {
        held = length;
        break;
      }
    }
    this.#carry = combined.slice(combined.length - held);
    return combined.slice(0, combined.length - held);
  }

  /**
   * What the stream held back, once it has ended. The held text is the start of a token that never
   * completed, so it is shown as redacted, never as the piece of the token it is.
   */
  flush(): string {
    const held = this.#carry !== '';
    this.#carry = '';
    return held ? REDACTED : '';
  }
}

/**
 * Every secret the client has a live child for. All text that came from a child and leaves the
 * client, in a diagnostic or an error, goes through this one object, so a field added later is
 * covered by routing it here and cannot skip a per-site redaction.
 */
export class Shield {
  readonly #redactors = new Set<Redactor>();

  add(redactor: Redactor): void {
    this.#redactors.add(redactor);
  }

  redact(text: string): string {
    let shown = text;
    for (const redactor of this.#redactors) shown = redactor.redact(shown);
    return shown;
  }

  redactValue<Value>(value: Value): Value {
    let shown = value;
    for (const redactor of this.#redactors) shown = redactor.redactValue(shown);
    return shown;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * True only for a `failed` turn whose error is `unauthorized` or carries an HTTP status of 401:
 * the signal for the host to renew the credential and call `restart`.
 */
export function isCredentialRejected(result: CodexTurnResult): boolean {
  if (result.status !== 'failed') return false;
  const info: unknown = result.turn.error?.codexErrorInfo;
  if (info === 'unauthorized') return true;
  if (!isRecord(info)) return false;
  return Object.values(info).some(
    (variant) => isRecord(variant) && variant['httpStatusCode'] === 401,
  );
}

/** A request time limit must be a positive, finite number of milliseconds. */
export function assertTimeout(value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive, finite number of milliseconds.`);
  }
}
