import { CodexRequestError } from './errors.ts';
import type { GetAccountRateLimitsResponse } from './protocol/v2/GetAccountRateLimitsResponse.ts';
import type { GetAccountResponse } from './protocol/v2/GetAccountResponse.ts';

/** A value Codex reported, or the fact that it did not. Never a default standing in for the value. */
export type CodexReading<Value> =
  | { readonly status: 'known'; readonly value: Value }
  | { readonly status: 'unknown'; readonly reason: 'no-account' | 'unsupported' | 'malformed' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * What Codex reports about its account. With a credential supplied through the environment Codex
 * reports `account: null`; that is `unknown`, not a signed-out account.
 */
export async function readCodexAccount(client: {
  readAccount(): Promise<GetAccountResponse>;
}): Promise<CodexReading<NonNullable<GetAccountResponse['account']>>> {
  const response: unknown = await client.readAccount();
  if (!isRecord(response) || !('account' in response)) {
    return { status: 'unknown', reason: 'malformed' };
  }
  const { account } = response;
  if (account === null) return { status: 'unknown', reason: 'no-account' };
  if (!isRecord(account) || typeof account['type'] !== 'string') {
    return { status: 'unknown', reason: 'malformed' };
  }
  return { status: 'known', value: account as NonNullable<GetAccountResponse['account']> };
}

/**
 * The account's rate limits. Codex refuses the read (-32600) for an environment credential; that is
 * `unknown`. Any other failure, a closed client included, is the caller's to handle.
 */
export async function readCodexRateLimits(client: {
  readRateLimits(): Promise<GetAccountRateLimitsResponse>;
}): Promise<CodexReading<GetAccountRateLimitsResponse>> {
  let response: unknown;
  try {
    response = await client.readRateLimits();
  } catch (error) {
    if (error instanceof CodexRequestError && error.code === -32600) {
      return { status: 'unknown', reason: 'unsupported' };
    }
    throw error;
  }
  if (!isRecord(response) || !isRecord(response['rateLimits'])) {
    return { status: 'unknown', reason: 'malformed' };
  }
  return { status: 'known', value: response as GetAccountRateLimitsResponse };
}
