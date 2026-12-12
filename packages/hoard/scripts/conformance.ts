/**
 * Run the Hoard conformance suite against a live S3-compatible endpoint, Cloudflare R2's S3 API
 * being the certified target. It writes and removes only keys under a per-run prefix.
 *
 *   S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com S3_REGION=auto S3_BUCKET=... \
 *   S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... bun packages/hoard/scripts/conformance.ts
 *
 * Exit 0 when every case passes, 1 when a case fails, and 3 when a variable is unset (one line
 * naming the variables, never their values). It prints case names and error codes only.
 */

import {
  conformanceConfigurationFromEnvironment,
  missingVariablesMessage,
} from '../src/conformance-environment.test-support.ts';
import { createConformanceSuite } from '../src/conformance.test-support.ts';
import { ObjectStoreError } from '../src/operations.ts';

/** Stores record an upload's start time to the second, so the suite waits a little over one. */
const CLOCK_ADVANCE_MILLISECONDS = 1_500;

const environment = conformanceConfigurationFromEnvironment(process.env);
if (!environment.ok) {
  console.error(missingVariablesMessage(environment.missing));
  process.exit(3);
}

const suite = createConformanceSuite({
  ...environment.configuration,
  advanceClock: () =>
    new Promise((resolve) => {
      setTimeout(resolve, CLOCK_ADVANCE_MILLISECONDS);
    }),
});

function describeFailure(error: unknown): string {
  if (error instanceof ObjectStoreError) {
    return `ObjectStoreError ${error.code}${error.status === undefined ? '' : ` (${error.status})`}`;
  }
  return error instanceof Error ? error.name : 'unknown';
}

let failed = 0;
try {
  for (const { name, run } of suite.cases) {
    try {
      await run();
      console.log(`ok   ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}: ${describeFailure(error)}`);
    }
  }
} finally {
  await suite.cleanup();
}
console.log(`${suite.cases.length - failed} passed, ${failed} failed (prefix ${suite.prefix})`);
process.exit(failed === 0 ? 0 : 1);
