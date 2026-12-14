import { describe, expect, test } from 'bun:test';

import {
  conformanceConfigurationFromEnvironment,
  missingVariablesMessage,
} from './conformance-environment.test-support.ts';

const complete = {
  S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  S3_REGION: 'auto',
  S3_BUCKET: 'bucket',
  S3_ACCESS_KEY_ID: 'key-id',
  S3_SECRET_ACCESS_KEY: 'secret-value',
};

describe('conformance environment', () => {
  test('reads a complete environment', () => {
    expect(conformanceConfigurationFromEnvironment(complete)).toEqual({
      ok: true,
      configuration: {
        endpoint: complete.S3_ENDPOINT,
        region: 'auto',
        bucket: 'bucket',
        accessKeyId: 'key-id',
        secretAccessKey: 'secret-value',
      },
    });
  });

  test('names every unset or empty variable and no value', () => {
    const result = conformanceConfigurationFromEnvironment({
      ...complete,
      S3_BUCKET: '',
      S3_SECRET_ACCESS_KEY: undefined,
    });
    expect(result).toEqual({ ok: false, missing: ['S3_BUCKET', 'S3_SECRET_ACCESS_KEY'] });
    const message = missingVariablesMessage(['S3_BUCKET', 'S3_SECRET_ACCESS_KEY']);
    expect(message).toBe(
      'The conformance run needs these environment variables: S3_BUCKET, S3_SECRET_ACCESS_KEY.',
    );
    expect(message).not.toContain('\n');
    for (const value of Object.values(complete)) expect(message).not.toContain(value);
  });
});
