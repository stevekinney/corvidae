/**
 * COR-3477: DropZone and FileUpload read a real folder. The folder is written to disk and dragged
 * over the DevTools protocol, which gives the page the same directory entries a person's drag does.
 */

import { fixtureRoute } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;
let skill: string;

test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'cinder-folder-drop-'));
  skill = join(root, 'skill');
  await mkdir(join(skill, 'docs', 'deep'), { recursive: true });
  await writeFile(join(skill, 'run.ts'), 'export {};\n');
  await writeFile(join(skill, 'docs', 'deep', 'a.md'), '# A\n');
});

test.afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Drags the folder onto the middle of `target` and drops it. */
async function dropFolder(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('The drop target is not on screen.');
  const session = await page.context().newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await session.send('Input.dispatchDragEvent', {
      type,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      data: { items: [], files: [skill], dragOperationsMask: 1 },
    });
  }
}

/** A browser gives a folder's entries in no promised order, so the paths are compared sorted. */
async function expectPaths(list: Locator): Promise<void> {
  await expect(list.locator('li')).toHaveCount(2);
  const paths = await list.locator('li').allTextContents();
  expect(paths.toSorted()).toEqual(['skill/docs/deep/a.md', 'skill/run.ts']);
}

test.describe('a dropped folder', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(fixtureRoute('folder-drop'), { waitUntil: 'load' });
  });

  test('reaches DropZone as its files and their paths', async ({ page }) => {
    await dropFolder(page, page.getByTestId('page-target'));
    await expectPaths(page.getByTestId('zone-paths'));
    await expect(page.getByTestId('upload-paths').locator('li')).toHaveCount(0);
  });

  test('reaches FileUpload as its files and their paths', async ({ page }) => {
    await dropFolder(page, page.locator('.cinder-file-upload__dropzone'));
    await expectPaths(page.getByTestId('upload-paths'));
    await expect(page.getByTestId('zone-paths').locator('li')).toHaveCount(0);
  });

  test('chosen with Choose folder gives FileUpload the same paths', async ({ page }) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Choose folder' }).click(),
    ]);
    await chooser.setFiles(skill);
    await expectPaths(page.getByTestId('upload-paths'));
  });
});
