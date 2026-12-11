import type { ConformanceConfiguration } from './conformance.test-support.ts';

/** The environment variables that name a live endpoint for `scripts/conformance.ts`. */
export const CONFORMANCE_VARIABLES = [
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
] as const;

export type ConformanceEnvironmentResult =
  | { readonly ok: true; readonly configuration: Omit<ConformanceConfiguration, 'advanceClock'> }
  | { readonly ok: false; readonly missing: readonly string[] };

/** Read the live endpoint from an environment. A variable that is unset or empty is missing; no value is ever reported. */
export function conformanceConfigurationFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): ConformanceEnvironmentResult {
  const missing = CONFORMANCE_VARIABLES.filter((name) => (environment[name] ?? '') === '');
  if (missing.length > 0) return { ok: false, missing };
  return {
    ok: true,
    configuration: {
      endpoint: environment['S3_ENDPOINT'] ?? '',
      region: environment['S3_REGION'] ?? '',
      bucket: environment['S3_BUCKET'] ?? '',
      accessKeyId: environment['S3_ACCESS_KEY_ID'] ?? '',
      secretAccessKey: environment['S3_SECRET_ACCESS_KEY'] ?? '',
    },
  };
}

/** The one-line message the script prints, naming variables and never values. */
export function missingVariablesMessage(missing: readonly string[]): string {
  return `The conformance run needs these environment variables: ${missing.join(', ')}.`;
}
