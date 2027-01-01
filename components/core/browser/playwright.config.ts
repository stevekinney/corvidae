import { packageSuiteConfiguration } from '@lostgradient/testing/browser/playwright-configuration';
import { devices } from '@playwright/test';

// Chromium is the gate; the other engines run only through `test:browser:engines`.
export default packageSuiteConfiguration({
  root: import.meta.dirname,
  projects: [
    {
      name: 'firefox-disclosure-order',
      testMatch: '**/unhydrated-disclosure-order.playwright.ts',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-disclosure-order',
      testMatch: '**/unhydrated-disclosure-order.playwright.ts',
      use: { ...devices['Desktop Safari'] },
    },
    // The cases of the region spec that an engine answers differently; the rest is Chromium's.
    {
      name: 'firefox-region-disclosures',
      testMatch: '**/unhydrated-region-disclosures.playwright.ts',
      grep: /moves no closed or open|selects no text/u,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-region-disclosures',
      testMatch: '**/unhydrated-region-disclosures.playwright.ts',
      grep: /moves no closed or open|selects no text/u,
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'firefox-menus',
      testMatch: '**/unhydrated-menus.playwright.ts',
      grepInvert: /design review captures/u,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-menus',
      testMatch: '**/unhydrated-menus.playwright.ts',
      grepInvert: /design review captures/u,
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'firefox-carousel-drag',
      testMatch: '**/carousel-drag.playwright.ts',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-carousel-drag',
      testMatch: '**/carousel-drag.playwright.ts',
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'firefox-popover',
      testMatch: '**/unhydrated-popover.playwright.ts',
      grepInvert: /@chromium/u,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-popover',
      testMatch: '**/unhydrated-popover.playwright.ts',
      grepInvert: /@chromium/u,
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'firefox-lists',
      testMatch: '**/unhydrated-lists.playwright.ts',
      grepInvert: /@chromium/u,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-lists',
      testMatch: '**/unhydrated-lists.playwright.ts',
      grepInvert: /@chromium/u,
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'firefox-speed-dial',
      testMatch: '**/unhydrated-speed-dial.playwright.ts',
      grepInvert: /design review captures/u,
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-speed-dial',
      testMatch: '**/unhydrated-speed-dial.playwright.ts',
      grepInvert: /design review captures/u,
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'firefox-sign-in',
      testMatch: '**/sign-in-typed-before-hydration.playwright.ts',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit-sign-in',
      testMatch: '**/sign-in-typed-before-hydration.playwright.ts',
      use: { ...devices['Desktop Safari'] },
    },
  ],
});
