/// <reference lib="dom" />
import { expect, test, type Locator } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';
import { tabToFirstInteractiveStep } from '../../../../testing/testing/src/playwright/steps-focus-alignment-helpers.ts';

const ROLLOUT_ROUTE = `${fixtureRoute('steps')}&wrapped=1`;
const TRACK_TOLERANCE = 1;

async function measureTrack(rollout: Locator) {
  const rows = rollout.getByRole('listitem');
  await expect(rows).toHaveCount(6);
  return rows.evaluateAll((items) =>
    items.map((item) => {
      const marker = item.querySelector('.cinder-steps__marker')?.getBoundingClientRect();
      if (!marker) throw new Error('Missing step marker');
      const connector = item.querySelector('.cinder-steps__connector')?.getBoundingClientRect();
      return {
        width: item.getBoundingClientRect().width,
        markerX: marker.left + marker.width / 2,
        markerY: marker.top + marker.height / 2,
        markerTop: marker.top,
        markerBottom: marker.bottom,
        connector: connector && {
          left: connector.left,
          right: connector.right,
          top: connector.top,
          bottom: connector.bottom,
          width: connector.width,
          height: connector.height,
        },
      };
    }),
  );
}

for (const { width, colorScheme } of [
  { width: 1280, colorScheme: 'light' },
  { width: 1280, colorScheme: 'dark' },
  { width: 375, colorScheme: 'light' },
] as const) {
  test.describe(`Wrapped Steps at ${width}px in ${colorScheme}`, () => {
    const phone = width === 375;
    test.use({ viewport: { width, height: 800 }, colorScheme, hasTouch: phone, isMobile: phone });

    test('preserves the marker track and separates adjacent horizontal text', async ({
      page,
    }, testInfo) => {
      await page.addInitScript(
        (theme) => localStorage.setItem('browser-fixture-theme', theme),
        colorScheme,
      );
      await page.goto(ROLLOUT_ROUTE);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      const interactive = page.getByRole('navigation', { name: 'Interactive rollout' });
      const ordinary = page.getByRole('navigation', { name: 'Rollout progress' });
      await expect(interactive).toBeInViewport({ ratio: 1 });
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      if (!phone) await expect(ordinary).toBeInViewport({ ratio: 1 });
      await testInfo.attach(`Wrapped Steps at ${width}px in ${colorScheme}`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });

      const space3 = await interactive.evaluate((element) => {
        const probe = document.createElement('span');
        probe.style.cssText = 'position: absolute; inline-size: var(--cinder-space-3)';
        element.append(probe);
        const { width } = probe.getBoundingClientRect();
        probe.remove();
        return width;
      });
      expect(space3).toBeGreaterThan(0);

      for (const rollout of [interactive, ordinary]) {
        const name = await rollout.getAttribute('aria-label');
        await expect(rollout).toHaveAttribute('data-cinder-orientation', 'horizontal');
        const track = await measureTrack(rollout);
        for (const [index, step] of track.entries()) {
          const next = track[index + 1];
          if (!phone) {
            expect(Math.abs(step.width - 540 / track.length)).toBeLessThanOrEqual(TRACK_TOLERANCE);
          }
          if (!next) {
            expect(step.connector).toBeUndefined();
            continue;
          }
          const connector = step.connector;
          if (!connector) throw new Error(`Missing connector after step ${index + 1} in ${name}`);
          if (phone) {
            const connectorX = connector.left + connector.width / 2;
            expect(Math.abs(connectorX - step.markerX)).toBeLessThanOrEqual(TRACK_TOLERANCE);
            expect(Math.abs(connectorX - next.markerX)).toBeLessThanOrEqual(TRACK_TOLERANCE);
            expect(Math.abs(connector.top - step.markerBottom)).toBeLessThanOrEqual(
              TRACK_TOLERANCE,
            );
            // The pinned vertical fallback leaves 4px of breathing room before the next marker.
            expect(next.markerTop - connector.bottom).toBe(4);
          } else {
            expect(Math.abs(connector.left - step.markerX)).toBeLessThanOrEqual(TRACK_TOLERANCE);
            expect(Math.abs(connector.right - next.markerX)).toBeLessThanOrEqual(TRACK_TOLERANCE);
            const connectorY = connector.top + connector.height / 2;
            expect(Math.abs(connectorY - step.markerY)).toBeLessThanOrEqual(TRACK_TOLERANCE);
            expect(Math.abs(connectorY - next.markerY)).toBeLessThanOrEqual(TRACK_TOLERANCE);
          }
        }

        if (phone) continue;
        await expect(rollout).toHaveCSS('width', '540px');
        const rows = rollout.getByRole('listitem');
        for (const part of ['label', 'description']) {
          const text = `.cinder-steps__${part}`;
          const [ramp, watch] = await Promise.all(
            [rows.nth(2).locator(text), rows.nth(3).locator(text)].map((box) =>
              box.evaluate((element) => {
                const range = document.createRange();
                range.selectNodeContents(element);
                const { left, right } = element.getBoundingClientRect();
                return { lines: range.getClientRects().length, left, right };
              }),
            ),
          );
          if (!ramp || !watch) throw new Error(`Missing adjacent ${part} measurements`);
          expect(ramp.lines, `${name} Ramp ${part} wraps`).toBeGreaterThan(1);
          expect(watch.lines, `${name} Watch ${part} wraps`).toBeGreaterThan(1);
          expect
            .soft(watch.left - ramp.right, `${name} ${part} box gutter (px)`)
            .toBeGreaterThanOrEqual(space3);
        }
      }

      if (phone) {
        const focus = await tabToFirstInteractiveStep(page);
        const focusedLabel = await interactive
          .locator('a:focus-visible .cinder-steps__label')
          .boundingBox();
        if (!focusedLabel) throw new Error('Missing focused step label');
        expect(focus.matchesFocusVisible).toBe(true);
        expect(focus.ringOutsetPx).toBeGreaterThan(0);
        // The label keeps its gutter from the marker. The anchor pads its words inline for the focus
        // ring and hands the room back at the start, so the ring starts before the label and the
        // label does not move.
        expect(Math.abs(focusedLabel.x - focus.marker.right - space3)).toBeLessThanOrEqual(
          TRACK_TOLERANCE,
        );
        expect(focus.anchor.left).toBeLessThan(focusedLabel.x);
        // On touch the anchor is a 44px hit area around a 24px marker, so it starts above the
        // marker by half the difference and still holds it.
        expect(
          focus.marker.top - focus.anchor.top,
          `anchor ${JSON.stringify(focus.anchor)}, marker ${JSON.stringify(focus.marker)}`,
        ).toBeGreaterThanOrEqual(-TRACK_TOLERANCE);
        expect(focus.marker.top - focus.anchor.top).toBeLessThanOrEqual(
          (44 - (focus.marker.bottom - focus.marker.top)) / 2 + TRACK_TOLERANCE,
        );
        expect(focus.anchor.bottom).toBeGreaterThanOrEqual(focus.marker.bottom - TRACK_TOLERANCE);
      }
    });
  });
}
