/// <reference lib="dom" />
/**
 * A mouse drag in a `Carousel`, over every direction, alignment, number of slides in view, window
 * width and starting place: the row rests on a slide in the direction of the drag, or stays where it
 * was at the end, without jumping back, and no slide on the screen is blank while it is dragged.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { buildBrowser } from '@lostgradient/testing';
import { FIXTURE_ORIGIN } from '@lostgradient/testing/browser/fixture-port';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  openServerRenderedPage,
  renderServerPage,
  type ServerRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';

const SOURCE = new URL('./server-rendered/drag-table.svelte', import.meta.url).pathname;
const PATH = '/server-rendered/drag-table';

let rendered: ServerRenderedPage;
let clientOutputs: { path: string; type: string; body: Buffer }[] = [];

test.beforeAll(async () => {
  rendered = await renderServerPage(SOURCE);
  const directory = await mkdtemp(join(tmpdir(), 'cinder-hydrate-drag-table-'));
  try {
    const entry = new URL('./server-rendered/hydrate-drag-table.ts', import.meta.url).pathname;
    const result = await buildBrowser({
      entrypoints: [entry],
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

async function open(page: Page): Promise<void> {
  const styles: string[] = [];
  for (const output of clientOutputs) {
    await page.route(new URL(`/${basename(output.path)}`, FIXTURE_ORIGIN).href, (route) =>
      route.fulfill({ status: 200, contentType: output.type, body: output.body }),
    );
    if (output.path.endsWith('.css')) styles.push(`/${basename(output.path)}`);
  }
  await openServerRenderedPage(page, rendered, { path: PATH });
  for (const url of styles) await page.addStyleTag({ url });
  await page.addScriptTag({ url: '/hydrate-drag-table.js', type: 'module' });
  await expect(page.locator('body[data-hydrated]')).toBeVisible();
}

/** Waits for the row to hold one position for half a second, and returns every frame it was at. */
function frames(row: Locator): Promise<number[]> {
  return row.evaluate(
    (element) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = [];
        let still = 0;
        const read = () => {
          const at = element.scrollLeft;
          still =
            at === seen.at(-1) && !element.hasAttribute('data-cinder-dragging') ? still + 1 : 0;
          seen.push(at);
          if (still < 30) requestAnimationFrame(read);
          else resolve(seen);
        };
        read();
      }),
  );
}

/** Where the row is, how far it goes, and whether a slide lines up with it. */
function measure(row: Locator, align: string, rightToLeft: boolean) {
  return row.evaluate(
    (element, [align, rightToLeft]) => {
      const anchor = (box: DOMRect) =>
        align === 'center' ? box.left + box.width / 2 : rightToLeft ? box.right : box.left;
      const own = element.getBoundingClientRect();
      const boxes = [...element.children].map((slide) => slide.getBoundingClientRect());
      const at = Math.abs(element.scrollLeft);
      const end = element.scrollWidth - element.clientWidth;
      return {
        at,
        end,
        slide: Math.max(...boxes.map((box) => box.width)),
        lined:
          at <= 2 || at >= end - 2 || boxes.some((box) => Math.abs(anchor(box) - anchor(own)) <= 2),
        /** Slides on the screen that are not drawn. */
        blank: [...element.children].filter((slide, index) => {
          const box = boxes[index]!;
          const shown = Math.min(box.right, own.right) - Math.max(box.left, own.left);
          return shown > 2 && slide.hasAttribute('data-cinder-collapsed');
        }).length,
      };
    },
    [align, rightToLeft] as const,
  );
}

for (const width of [390, 1280]) {
  test.describe(`at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });

    for (const direction of ['ltr', 'rtl'] as const) {
      for (const align of ['start', 'center'] as const) {
        for (const inView of [1, 2, 3]) {
          for (const [place, dot] of [
            ['first', 1],
            ['middle', 4],
            ['last', 7],
          ] as const) {
            test(`${direction}, ${align}, ${inView} in view, from the ${place} slide`, async ({
              page,
            }) => {
              await open(page);
              const name = `${direction}-${align}-${inView}`;
              const row = page.getByTestId(name).locator('.cinder-carousel__viewport');
              const rightToLeft = direction === 'rtl';
              await row.scrollIntoViewIfNeeded();
              if (place !== 'first') {
                await page
                  .getByTestId(name)
                  .getByRole('button', { name: `Go to Slide ${dot}` })
                  .click();
                await frames(row);
              }
              const results: string[] = [];
              for (const step of ['on', 'on', 'back'] as const) {
                await row.scrollIntoViewIfNeeded();
                const before = await measure(row, align, rightToLeft);
                const box = (await row.boundingBox())!;
                // On is toward later slides: leftward in a left-to-right row.
                const sign = (step === 'on' ? -1 : 1) * (rightToLeft ? -1 : 1);
                const from = box.x + box.width * (sign < 0 ? 0.85 : 0.15);
                const y = box.y + box.height / 2;
                await page.mouse.move(from, y);
                await page.mouse.down();
                await page.mouse.move(from + sign * box.width * 0.7, y, { steps: 10 });
                const held = await measure(row, align, rightToLeft);
                const seen = frames(row);
                await page.mouse.up();
                const positions = await seen;
                const rest = positions.map(Math.abs);
                const after = await measure(row, align, rightToLeft);
                const jump = Math.max(0, ...rest.slice(1).map((at, i) => Math.abs(at - rest[i]!)));
                const stuck = step === 'on' ? before.at >= before.end - 2 : before.at <= 2;
                const went = step === 'on' ? after.at - before.at : before.at - after.at;
                const wrong = [
                  held.blank > 0 && `${held.blank} blank`,
                  !after.lined && 'between slides',
                  jump > after.slide / 2 && `jumped ${Math.round(jump)}`,
                  stuck ? Math.abs(went) > 2 && 'left the end' : went <= 2 && 'did not move',
                ].filter(Boolean);
                if (wrong.length > 0) {
                  results.push(
                    `${step}: ${wrong.join(', ')} (${Math.round(before.at)} to ${Math.round(after.at)} of ${after.end})`,
                  );
                }
              }
              expect(results).toEqual([]);
            });
          }
        }
      }
    }
  });
}
