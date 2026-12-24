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

export default packageSuiteConfiguration({
  root: import.meta.dirname,
  projects: [
    { name: 'firefox', use: { ...devices['Desktop Firefox'], ...firefoxHome } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
