import { FIXTURE_ORIGIN, FIXTURE_PORT } from '@lostgradient/testing/browser/fixture-port';
import { defineConfig, devices } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { TEST_TIMEOUT_MILLISECONDS } from '../../../../scripts/test-deadlines.ts';
import { HANG_GUARD_MILLISECONDS } from '../../../../testing/testing/src/hang-guard.ts';
import { environmentConfiguration } from './environment-configuration.ts';

// Playwright forces color in its workers and web servers. Remove the conflicting
// inherited opt-out in this test process before those children are created.
delete process.env['NO_COLOR'];

const isPreview = environmentConfiguration().fixtureHostMode === 'preview';
const repositoryRoot = resolve(import.meta.dirname, '../../../..');
const placement = JSON.parse(
  readFileSync(
    resolve(repositoryRoot, 'packages/component-tooling/browser-spec-placement.json'),
    'utf8',
  ),
) as { specs: Record<string, string>; splitSpecs?: Record<string, string> };
const movedSpecs = Object.entries(placement.specs)
  .filter(([file]) => file !== 'components-sweep.playwright.ts')
  .map(
    ([file, directory]) => `**/${posix.normalize(`components/${directory}/browser/tests/${file}`)}`,
  );
const splitSpecs = Object.values(placement.splitSpecs ?? {}).map((path) => `**/${path}`);
process.env['BROWSER_FIXTURE_URL'] = FIXTURE_ORIGIN;
process.env['BROWSER_FIXTURE_MANIFEST'] ??= resolve(
  import.meta.dirname,
  '..',
  '.playwright',
  'manifest.json',
);

export default defineConfig({
  testDir: repositoryRoot,
  testMatch: [
    ...movedSpecs,
    ...splitSpecs,
    '**/{components,packages}/*/browser/tests/components-sweep.playwright.ts',
  ],
  // The one deadline every blocking test shares (`scripts/test-deadlines.ts`), as the Bun lanes use.
  timeout: TEST_TIMEOUT_MILLISECONDS,
  expect: { timeout: HANG_GUARD_MILLISECONDS },
  use: {
    baseURL: FIXTURE_ORIGIN,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: isPreview
      ? `bun scripts/build.ts && bun scripts/serve.ts --preview --port ${FIXTURE_PORT}`
      : `bun --watch scripts/serve.ts --port ${FIXTURE_PORT}`,
    cwd: import.meta.dirname,
    url: `${FIXTURE_ORIGIN}/ready`,
    reuseExistingServer: false,
    // Readiness is `/ready` answering, bounded only by the hang guard: a busy host starts the
    // fixture server slowly, never wrongly (COR-2305).
    timeout: HANG_GUARD_MILLISECONDS,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'firefox-keyboard',
      testMatch: '**/keyboard-scroll.playwright.ts',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-keyboard',
      testMatch: '**/keyboard-scroll.playwright.ts',
      use: { ...devices['Desktop Safari'] },
    },
    // The terminal's specs and their Firefox and WebKit projects are the terminal package's
    // (`components/terminal/browser/playwright.config.ts`, COR-2080).
  ],
});
