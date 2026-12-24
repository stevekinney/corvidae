/**
 * COR-3485: a local path or a credential-shaped value is refused inside other text, not only at the
 * start of a field, and ordinary values that look close to one still parse.
 */
import { describe, expect, test } from 'bun:test';

import { parseWorkerRegistrationRequest } from '@lostgradient/backchannel/worker-contracts';

import { temporalRegistrationRequest } from './worker-contracts.test-support.ts';

type Field =
  'runtime.name' | 'runtime.version' | 'sdkVersion' | 'engine.taskQueue' | 'workerId' | 'activity';

const textFields: readonly Field[] = [
  'runtime.name',
  'runtime.version',
  'sdkVersion',
  'engine.taskQueue',
];

function registrationWith(field: Field, value: string) {
  const request = structuredClone(temporalRegistrationRequest) as unknown as {
    workerId: string;
    sdkVersion: string;
    runtime: { name: string; version: string };
    engine: { taskQueue: string };
    activities: string[];
  };
  if (field === 'workerId') request.workerId = value;
  else if (field === 'activity') request.activities = [value];
  else if (field === 'sdkVersion') request.sdkVersion = value;
  else if (field === 'runtime.name') request.runtime.name = value;
  else if (field === 'runtime.version') request.runtime.version = value;
  else request.engine.taskQueue = value;
  return request;
}

function codesOf(field: Field, value: string): string[] {
  const result = parseWorkerRegistrationRequest(registrationWith(field, value));
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

/** Fake values: none is a real credential or a real path. */
const embeddedSecrets = [
  'node AKIAIOSFODNN7EXAMPLE',
  'node sk-ant-api03-abcdefghijklmnop',
  'n Bearer abc123',
  'key=AKIAIOSFODNN7EXAMPLE',
  'w-AKIAIOSFODNN7EXAMPLE',
  'AKIAIOSFODNN7EXAMPLE',
  'node sk-proj-abcDEFghiJKLmnoPQRst',
  'node sk-or-v1-0123456789abcdef',
  'node sk_live_51Habcdefghij0123',
  'node pk_test_abcdefghijklmnop',
  'node rk_live_abcdefghijklmnop',
  'node sk-abcdefghijklmnopqrstuvwx',
  'n Bearer abcdefghijklmnop',
];
const embeddedPaths = [
  'node /Users/alice/bin/node',
  'node ~/x',
  'node ./x',
  'node@/Users/alice/bin',
  'node //Users/alice',
  '-C/Users/alice',
  'run>/home/alice',
  'a>/srv/x',
  'node --cwd/Users/alice',
];
const otherShapes = [
  { value: 'w_ASIAIOSFODNN7EXAMPLE', code: 'secret_shaped' },
  { value: 'n ghp_fakefakefake0123456789', code: 'secret_shaped' },
  { value: 'n github_pat_fakefakefake0123456789', code: 'secret_shaped' },
  { value: 'n xoxb-000000-fakefake', code: 'secret_shaped' },
  { value: 'n glpat-fakefakefake01234567', code: 'secret_shaped' },
  { value: 'n eyJmYWtlIjoiZmFrZSJ9', code: 'secret_shaped' },
  { value: 'a token Basic abc123', code: 'secret_shaped' },
  { value: 'node ../x', code: 'local_path' },
  { value: 'node ~alice/x', code: 'local_path' },
  { value: 'cwd=/srv/x', code: 'local_path' },
  { value: 'node (C:/x)', code: 'local_path' },
];

describe('a shape inside other text', () => {
  const refused = [
    ...embeddedSecrets.flatMap((value) =>
      textFields.map((field) => ({ field, value, code: 'secret_shaped' })),
    ),
    ...['w-AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'].map((value) => ({
      field: 'workerId' as const,
      value,
      code: 'secret_shaped',
    })),
    ...embeddedPaths.flatMap((value) =>
      textFields.map((field) => ({ field, value, code: 'local_path' })),
    ),
    ...otherShapes.map((row) => ({ field: 'runtime.name' as const, ...row })),
  ];

  test.each(refused)('refuses $value in $field as $code', ({ field, value, code }) => {
    const result = parseWorkerRegistrationRequest(registrationWith(field, value));

    expect(codesOf(field, value)).toEqual([code]);
    expect(JSON.stringify(result)).not.toContain(value);
  });
});

describe('an ordinary value that looks close to a refused one', () => {
  const ordinaryText = [
    'bun',
    'node-v24.1.0',
    '24.1.0',
    'internal-worker-realm',
    'unknown',
    '0.25.0',
    'task-queue/orders.v2',
    'orders / payments',
    'ip-10-0-0-1.ec2.internal',
    'worker-sk-bratislava-prod-01',
    'keys/pk-import',
    'eu-rk-1',
    'APAC-ASIA-1',
    'region ASIA-southeast',
    'Claude basic tier',
    'a token bucket limiter',
    'access token model',
    'with token v2 rotation',
    'microsoft .NET 9',
    'approx ~5 ms',
    'Node 24 (LTS)',
    'xoxo-service',
    'n ghp_short',
    'checkout-sk-notifications-v2',
    'notifications-pk-reconciliation-v2',
    'orders/pk-verification-2',
    'orders:/priority',
    'team/home/alerts',
    'Claude Basic gpt-4o-mini',
    'Session token v2.0.1',
    'Visual Basic 17.8.0',
  ];
  const ordinary = [
    ...textFields.flatMap((field) => ordinaryText.map((value) => ({ field, value }))),
    ...[
      'worker-weft-1',
      'worker-ip-10-0-0-1.ec2.internal',
      'orders:host-7.us-east-1',
      'desk-sk-2',
      'orders-sk-3f4e5d6c7b8a',
    ].map((value) => ({ field: 'workerId' as const, value })),
    { field: 'activity' as const, value: 'payments:pk-reconciliation-v2' },
  ];

  test.each(ordinary)('parses $value in $field', ({ field, value }) => {
    expect(codesOf(field, value)).toEqual([]);
  });
});

describe('a very long value', () => {
  test.each([
    { ending: 'node ~/x', filler: 'ab ', code: 'local_path' },
    { ending: 'bearer abc123', filler: 'a token ', code: 'secret_shaped' },
    { ending: 'AKIAIOSFODNN7EXAMPLE', filler: 'a sk-ab ', code: 'secret_shaped' },
  ])('still finds $ending at its end', ({ ending, filler, code }) => {
    const value = `${filler.repeat(50_000)}${ending}`;

    expect(codesOf('runtime.name', value).toSorted()).toEqual([code, 'too_long'].toSorted());
  });
});
