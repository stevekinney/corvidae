import { packageSuiteConfiguration } from '@lostgradient/testing/browser/playwright-configuration';
import { browserChildEnvironment } from '@lostgradient/testing/environment-configuration';
import { devices } from '@playwright/test';
import { tmpdir } from 'node:os';

// Firefox won't start as root when someone else owns the home directory, as in the CI container,
// where the job runs as root and the home directory belongs to the runner's user.
const firefoxHome =
  process.getuid?.() === 0
    ? { launchOptions: { env: { ...browserChildEnvironment(), HOME: tmpdir() } } }
    : {};

// The passkey cases need a virtual authenticator, which only Chromium has. Firefox and WebKit run
// every other file, so a new one runs there unless it is named here.
const testIgnore = '**/passkeys.playwright.ts';

export default packageSuiteConfiguration({
  root: import.meta.dirname,
  projects: [
    { name: 'firefox', testIgnore, use: { ...devices['Desktop Firefox'], ...firefoxHome } },
    { name: 'webkit', testIgnore, use: { ...devices['Desktop Safari'] } },
  ],
});
