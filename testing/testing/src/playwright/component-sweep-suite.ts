import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { environmentConfiguration } from '../environment-configuration.ts';
import { applyComponentFilter, loadManifest, parseComponentFilter } from '../index.ts';
import type { ComponentPageFixture } from './component-page-fixture.ts';

/** The root chat fixtures render a wall-clock receipt; freeze only their browser captures. */
const CHAT_FIXTURE_TIME = new Date('2026-11-24T15:30:00.000Z');

export function capturePageFor(componentPage: ComponentPageFixture, slug: string) {
  if (slug !== 'chat' && slug !== 'conversation-transcript') return componentPage;
  return {
    open: async (args: Parameters<typeof componentPage.open>[0]) => {
      const onPage = args.onPage;
      return componentPage.open({
        ...args,
        onPage: async (page) => {
          await page.clock.setFixedTime(CHAT_FIXTURE_TIME);
          await onPage?.(page);
        },
      });
    },
  };
}

// The sweep mounts every fixture of every component in every theme and viewport: about half of the
// fixtures suite's cases. It lives apart from `components.playwright.ts` and runs in parallel mode
// so `playwright test --shard` deals its cases out one by one; as one serial file it was a single
// unit that no shard could split, and shard 1/4 took about 40 minutes (`components-sweep.bench.ts`).
// Baselines are keyed by component and fixture (`captureScreenshot`), never by this file's name.

// `CINDER_TEST_COMPONENTS` is an optional comma-separated allow-list supplied
// by the caller when a focused component run is useful. Empty, whitespace, or
// unset values run the full matrix. Unknown slugs throw so a stale scope
// selection cannot silently omit coverage.
export function componentSweepEntries(testDirectory: string) {
  const all = loadManifest();
  const selected = parseComponentFilter(
    environmentConfiguration().cinderTestComponents,
    new Set(all.map(({ slug }) => slug)),
  );
  const ownedPath = resolve(testDirectory, '..', '.playwright', 'owned-slugs.json');
  const owned: unknown = JSON.parse(readFileSync(ownedPath, 'utf8'));
  if (!Array.isArray(owned) || !owned.every((slug) => typeof slug === 'string'))
    throw new Error('Invalid owned fixture inventory.');
  return applyComponentFilter(all, selected).filter(
    ({ slug }) => owned.includes(slug) && slug !== 'terminal' && slug !== 'chat-stress',
  );
}
