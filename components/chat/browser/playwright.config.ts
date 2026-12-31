import { packageSuiteConfiguration } from '@lostgradient/testing/browser/playwright-configuration';
import { devices } from '@playwright/test';

// Chromium is the gate; the other engines run only through `test:browser:engines`.
export default packageSuiteConfiguration({
  root: import.meta.dirname,
  projects: [
    {
      name: 'firefox-chat-tool-calls',
      testMatch: '**/unhydrated-chat-tool-calls.playwright.ts',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-chat-tool-calls',
      testMatch: '**/unhydrated-chat-tool-calls.playwright.ts',
      use: { ...devices['Desktop Safari'] },
    },
  ],
});
