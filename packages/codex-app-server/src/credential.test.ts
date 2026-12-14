import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import {
  Redactor,
  assertCredentialOptions,
  assertTimeout,
  credentialArguments,
  isCredentialRejected,
  readToken,
} from './credential.ts';
import { everythingShown } from './error-text.test-support.ts';
import { CodexCredentialError, CodexRequestError } from './errors.ts';
import type { TurnError } from './protocol/v2/TurnError.ts';
import type { TurnStatus } from './protocol/v2/TurnStatus.ts';
import type { CodexTurnResult } from './turn.ts';

function resultOf(status: TurnStatus, codexErrorInfo?: unknown): CodexTurnResult {
  const error =
    codexErrorInfo === undefined
      ? null
      : ({
          message: 'failed',
          codexErrorInfo,
          additionalDetails: null,
          misalignment: null,
        } as TurnError);
  return {
    status,
    turn: {
      id: 'turn-1',
      rootTurnId: null,
      items: [],
      itemsView: 'full',
      status,
      error,
      startedAt: null,
      completedAt: null,
      durationMs: null,
    },
  };
}

describe('isCredentialRejected', () => {
  test('is true for the probed rejection: a failed turn with a 401 inside an HTTP connection failure', () => {
    expect(
      isCredentialRejected(resultOf('failed', { httpConnectionFailed: { httpStatusCode: 401 } })),
    ).toBe(true);
  });

  test('is true for `unauthorized` and for any variant that carries a 401', () => {
    expect(isCredentialRejected(resultOf('failed', 'unauthorized'))).toBe(true);
    expect(
      isCredentialRejected(
        resultOf('failed', { responseStreamConnectionFailed: { httpStatusCode: 401 } }),
      ),
    ).toBe(true);
  });

  test('is false for a 403, a 429, a status that is missing and other failures', () => {
    expect(
      isCredentialRejected(resultOf('failed', { httpConnectionFailed: { httpStatusCode: 403 } })),
    ).toBe(false);
    expect(
      isCredentialRejected(resultOf('failed', { httpConnectionFailed: { httpStatusCode: 429 } })),
    ).toBe(false);
    expect(
      isCredentialRejected(resultOf('failed', { httpConnectionFailed: { httpStatusCode: null } })),
    ).toBe(false);
    expect(isCredentialRejected(resultOf('failed', 'rateLimitExceeded'))).toBe(false);
    expect(isCredentialRejected(resultOf('failed'))).toBe(false);
  });

  test('is false for a turn that did not fail, whatever its error says', () => {
    expect(isCredentialRejected(resultOf('completed'))).toBe(false);
    expect(isCredentialRejected(resultOf('interrupted', 'unauthorized'))).toBe(false);
  });
});

describe('credentialArguments', () => {
  test('a plan token selects the ChatGPT plan provider that reads ACCESS_TOKEN', () => {
    expect(credentialArguments({ kind: 'plan-token', token: () => 'unused' })).toEqual([
      '-c',
      'model_provider="openai_chatgpt_plan"',
      '-c',
      'model_providers.openai_chatgpt_plan.name="ChatGPT plan"',
      '-c',
      'model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"',
      '-c',
      'model_providers.openai_chatgpt_plan.env_key="ACCESS_TOKEN"',
      '-c',
      'model_providers.openai_chatgpt_plan.wire_api="responses"',
      '-c',
      'model_providers.openai_chatgpt_plan.requires_openai_auth=false',
      '-c',
      'model_providers.openai_chatgpt_plan.supports_websockets=false',
    ]);
  });
});

describe('assertCredentialOptions', () => {
  const credential = { kind: 'api-key', token: () => 'unused' } as const;

  test('rejects extra arguments that set model_provider, in each spelling of -c', () => {
    for (const extra of [
      ['-c', 'model_provider="x"'],
      ['--config', ' model_provider = "x"'],
      ['--config=model_provider="x"'],
      ['-cmodel_provider="x"'],
    ]) {
      expect(() => assertCredentialOptions(credential, extra)).toThrow(TypeError);
    }
  });

  test('rejects extra arguments that set model_providers or one of its keys', () => {
    for (const extra of [
      ['-c', 'model_providers.x.name="y"'],
      ['-c', 'model_providers={x={name="y"}}'],
      ['-c', '"model_providers".x.name="y"'],
    ]) {
      expect(() => assertCredentialOptions(credential, extra)).toThrow(TypeError);
    }
  });

  test('allows other configuration, and anything at all without a credential', () => {
    expect(() => assertCredentialOptions(credential, ['-c', 'model="gpt-5"'])).not.toThrow();
    expect(() => assertCredentialOptions(undefined, ['-c', 'model_provider="x"'])).not.toThrow();
  });

  test('rejects a credential of the wrong shape', () => {
    expect(() => assertCredentialOptions({ kind: 'cookie', token: () => 'x' }, [])).toThrow(
      TypeError,
    );
    expect(() => assertCredentialOptions({ kind: 'api-key', token: 'x' }, [])).toThrow(TypeError);
    expect(() => assertCredentialOptions(null, [])).toThrow(TypeError);
  });
});

describe('readToken', () => {
  test('fails with the thrown error as the cause', async () => {
    const cause = new Error('the vault is closed');
    const error = await rejectionOf(
      readToken({
        kind: 'plan-token',
        token: () => {
          throw cause;
        },
      }),
    );
    expect(error).toBeInstanceOf(CodexCredentialError);
    expect((error as CodexCredentialError).cause).toBe(cause);
  });

  test('fails for an empty string, a non-string and a string with a null byte, without echoing it', async () => {
    for (const value of ['', 42, undefined, 'a\0b']) {
      const error = await rejectionOf(
        readToken({ kind: 'api-key', token: () => value as unknown as string }),
      );
      expect(error).toBeInstanceOf(CodexCredentialError);
      expect((error as Error).message).not.toContain('a\0b');
    }
  });

  test('returns the token of an asynchronous function', async () => {
    expect(await readToken({ kind: 'api-key', token: async () => 'secret' })).toBe('secret');
  });
});

describe('Redactor', () => {
  test('replaces the secret in whole strings and in nested plain values', () => {
    const redactor = new Redactor('s3cret');
    expect(redactor.redact('a s3cret b s3cret')).toBe('a [redacted] b [redacted]');
    expect(
      redactor.redactValue({ list: ['s3cret'], deep: { text: 'x s3cret' }, count: 3 }),
    ).toEqual({
      list: ['[redacted]'],
      deep: { text: 'x [redacted]' },
      count: 3,
    });
  });

  test('redacts a secret split across two pieces of a stream and holds nothing back at the end', () => {
    const redactor = new Redactor('s3cret');
    const shown = [redactor.push('token s3'), redactor.push('cret!'), redactor.flush()].join('');
    expect(shown).toBe('token [redacted]!');
  });

  test('a start of the secret still held when the stream ends is shown as redacted', () => {
    const redactor = new Redactor('s3cret');
    expect(redactor.push('ends with s3cr')).toBe('ends with ');
    expect(redactor.flush()).toBe('[redacted]');
    expect(redactor.flush()).toBe('');
  });

  test('releases a held piece that turned out not to be the secret', () => {
    const redactor = new Redactor('s3cret');
    const shown = [redactor.push('x s3'), redactor.push('ame'), redactor.flush()].join('');
    expect(shown).toBe('x s3ame');
  });
});

describe('everythingShown', () => {
  test('reaches a nested own field and a cause, so a secret hidden there is found', () => {
    const nested = new CodexRequestError('m', 1, 'text', { echo: { deep: 's3cret' } });
    expect(everythingShown(nested)).toContain('s3cret');
    expect(everythingShown(new Error('outer', { cause: new Error('inner s3cret') }))).toContain(
      's3cret',
    );
    expect(everythingShown(new Error('clean'))).not.toContain('s3cret');
  });
});

describe('assertTimeout', () => {
  test('accepts a positive finite number and rejects everything else with a TypeError', () => {
    expect(() => assertTimeout(1, 'limit')).not.toThrow();
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '5', null, undefined]) {
      expect(() => assertTimeout(bad, 'limit')).toThrow(TypeError);
    }
  });
});
