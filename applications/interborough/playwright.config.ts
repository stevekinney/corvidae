import { defineConfig, devices } from '@playwright/test';

import { TEST_TIMEOUT_MILLISECONDS } from '../../scripts/test-deadlines.ts';
import { HANG_GUARD_MILLISECONDS } from '../../testing/testing/src/hang-guard.ts';
import {
  browserQualification,
  designReviewColorScheme,
  isContinuousIntegration,
  requiresFreshServer,
  usesOwnedHost,
} from './scripts/environment-configuration.ts';
import { E2E_BASE_URL } from './tests/e2e/e2e-constants.ts';

// Playwright forces color in its workers and web servers. Remove the conflicting
// inherited opt-out in this test process before those children are created.
delete process.env['NO_COLOR'];

const continuousIntegration = isContinuousIntegration();
// Unset outside a design-review capture (`scripts/design-review-capture.ts`), which leaves Playwright's light default.
const colorScheme = designReviewColorScheme();

export default defineConfig({
  testDir: './tests',
  testMatch: browserQualification().enabled
    ? ['e2e/**/*.spec.ts', 'e2e/**/*.qualification.ts', 'panels/**/*.spec.ts']
    : ['e2e/**/*.spec.ts', 'panels/**/*.spec.ts'],
  // The one deadline every blocking test shares (`scripts/test-deadlines.ts`): the hang guard for a
  // wait and twice that for a test, never a performance bound a busy host can overrun. A spec that
  // names a shorter one fails `scripts/check-load-sensitive-deadlines.ts`.
  timeout: TEST_TIMEOUT_MILLISECONDS,
  expect: { timeout: HANG_GUARD_MILLISECONDS },
  fullyParallel: false,
  workers: 1,
  reporter: continuousIntegration ? [['line'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: E2E_BASE_URL,
    reducedMotion: 'reduce',
    ...(colorScheme === undefined ? {} : { colorScheme }),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // A capture that owns the host (`scripts/design-review-owned-host.ts`) has it serving already.
  ...(usesOwnedHost()
    ? {}
    : {
        webServer: {
          command: `bun ${new URL('./tests/e2e/e2e-server.ts', import.meta.url).pathname}`,
          // The host answers requests as soon as it listens, but `e2e-server.ts` seeds the ledger evidence
          // after that and prints this line only once every seed has settled. Readiness is that line
          // alone, not a URL that answers earlier, so a spec never reads a half-seeded server.
          wait: { stdout: /Interborough E2E host listening/ },
          // The browser launcher verifies the build first. This hang guard bounds fixture readiness
          // for the gated browser suite and design-review captures.
          timeout: HANG_GUARD_MILLISECONDS,
          // The batch validate (`scripts/run-gated-browser-suite.ts`) never reuses a server: a leftover
          // one on the port is another checkout's build, and the gate must test this tree.
          reuseExistingServer: !continuousIntegration && !requiresFreshServer(),
          // Without this, Playwright SIGKILLs the server, so its SIGTERM handler never removes the
          // `interborough-e2e-*` scratch directory (a build and four homes) and every run leaks it.
          gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      }),
});
