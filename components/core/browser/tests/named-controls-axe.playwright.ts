/// <reference lib="dom" />
/**
 * COR-3744: a control that takes a field `name` serves a native control, so its form posts with no
 * script, and may draw another one once mounted. Neither may put a role on an element that does not
 * allow it (axe's best-practice `aria-allowed-role`), as the options of a named `SegmentedControl`
 * did. Every such control is read as served and after it mounts, plain, disabled and in error.
 */

import { AxeBuilder } from '@axe-core/playwright';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/named-controls.svelte', import.meta.url).pathname;
const HYDRATE = new URL('./server-rendered/hydrate-named-controls.ts', import.meta.url).pathname;

let rendered: ServerRenderedPage;
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-named-controls-'));
  try {
    const result = await buildBrowser({
      entrypoints: [HYDRATE],
      outdir: directory,
      development: true,
    });
    clientOutputs = await Promise.all(
      result.outputs.map(async (output) => ({
        path: output.path,
        type: output.type,
        body: Buffer.from(await output.arrayBuffer()),
      })),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

/** Each element whose role axe refuses, after how many elements with a role it judged. */
async function refusedRoles(page: Page): Promise<string[]> {
  const { passes, violations } = await new AxeBuilder({ page })
    .withRules(['aria-allowed-role'])
    .analyze();
  // The page has roles axe allows, such as each switch, so an empty answer was really asked.
  expect(passes.flatMap((result) => result.nodes).length).toBeGreaterThan(0);
  return violations.flatMap((violation) => violation.nodes.map((node) => node.html));
}

test('no named control has a role its element does not allow, served or mounted', async ({
  page,
}) => {
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
  }
  await openServerRenderedPage(page, rendered, { path: '/server-rendered/named-controls' });
  await expect(page.locator('[data-control]')).toHaveCount(72);
  expect(await refusedRoles(page)).toEqual([]);

  await page.addScriptTag({ url: '/hydrate-named-controls.js', type: 'module' });
  await expect(page.locator('body[data-hydrated]')).toBeVisible();
  // What replaces its native control: the select-only combobox and the listbox of a mounted menu.
  await expect(page.locator('[data-control="multi-select"] [aria-haspopup="listbox"]')).toHaveCount(
    3,
  );
  expect(await refusedRoles(page)).toEqual([]);

  // Axe doesn't read what is hidden, so each control that opens something is read open too.
  const opened: string[] = [];
  for (const plain of await page.locator('[data-control][data-state="plain"]').all()) {
    const opener = plain.locator('[aria-expanded="false"]');
    if ((await opener.count()) === 0) continue;
    await opener.first().click();
    await expect(plain.locator('[aria-expanded="true"]').first()).toBeVisible();
    opened.push((await plain.getAttribute('data-control'))!);
    expect(await refusedRoles(page), opened.at(-1)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(plain.locator('[aria-expanded="true"]')).toHaveCount(0);
  }
  expect(opened).toEqual([
    'date-picker',
    'date-range-field',
    'color-picker',
    'combobox',
    'multi-select',
  ]);
});
