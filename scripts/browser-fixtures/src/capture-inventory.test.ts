import type { ComponentEntry } from '@lostgradient/testing';
import { expect, test } from 'bun:test';
import { expectedScreenshotImages, interactionScreenshotTests } from './capture-inventory.ts';

const fixture = {
  name: 'default',
  mode: 'direct',
  fixtureContentHash: 'fixture-source',
  category: 'visual-contract',
} as const;
const entries: ComponentEntry[] = [
  { name: 'Table', slug: 'table', route: '/table', fixtures: [fixture] },
  { name: 'Mega menu', slug: 'mega-menu', route: '/mega-menu', fixtures: [fixture] },
  { name: 'Terminal', slug: 'terminal', route: '/terminal' },
  { name: 'Chat stress', slug: 'chat-stress', route: '/chat-stress' },
];

test('lists the fixture matrix and explicit interactions before any images exist', () => {
  const images = expectedScreenshotImages(entries, undefined);
  expect(images).toHaveLength(14);
  expect(images).toContain('table/dark-mobile-default.png');
  expect(images).toContain('mega-menu/light-desktop-nested-open.png');
  expect(images.some((image) => image.startsWith('terminal/'))).toBe(false);
});

test('uses the same component scope for the sweep and interaction images', () => {
  expect(expectedScreenshotImages(entries, 'table')).toHaveLength(6);
  expect(expectedScreenshotImages(entries, 'mega-menu')).toHaveLength(8);
  expect(interactionScreenshotTests(['mega-menu'])).toHaveLength(2);
  expect(() => expectedScreenshotImages(entries, 'missing')).toThrow();
});

test('includes the resting and interacted images for declarations and the mobile Tabs override', () => {
  const interactive: ComponentEntry[] = [
    {
      name: 'Button',
      slug: 'button',
      route: '/button',
      fixtures: [
        {
          ...fixture,
          name: 'focused',
          interact: [{ action: 'click', target: { role: 'button', name: 'Activate' } }],
        },
      ],
    },
    {
      name: 'Tabs',
      slug: 'tabs',
      route: '/tabs',
      fixtures: [{ ...fixture, name: 'keyboard-next' }],
    },
  ];
  const buttons = expectedScreenshotImages(interactive, 'button');
  expect(buttons).toHaveLength(12);
  expect(buttons).toContain('button/dark-desktop-focused-resting.png');
  expect(buttons).toContain('button/dark-desktop-focused.png');
  const tabs = expectedScreenshotImages(interactive, 'tabs');
  expect(tabs).toHaveLength(8);
  expect(tabs).toContain('tabs/light-mobile-keyboard-next-resting.png');
  expect(tabs).not.toContain('tabs/light-desktop-keyboard-next-resting.png');
});
