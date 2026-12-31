import { packageSuiteConfiguration } from '@lostgradient/testing/browser/playwright-configuration';
import { devices } from '@playwright/test';

// Chromium is the gate; the other engines run only through `test:browser:engines`.
export default packageSuiteConfiguration({
  root: import.meta.dirname,
  projects: [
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
    {
      name: 'firefox-speed-dial-fit',
      testMatch: '**/speed-dial-fit.playwright.ts',
      grepInvert: /by a swipe/u,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-speed-dial-fit',
      testMatch: '**/speed-dial-fit.playwright.ts',
      grepInvert: /by a swipe/u,
      use: { ...devices['Desktop Safari'] },
    },
  ],
});
