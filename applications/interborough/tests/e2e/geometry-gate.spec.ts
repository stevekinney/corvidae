import { auditCapture } from '@lostgradient/testing/design-review-geometry';
import { measureGeometry } from '@lostgradient/testing/design-review-geometry-probe';
import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { SAMPLE_NOW, SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { readSampleWorldRecords } from '~/fixtures/sample-world-records.ts';
import { settleForCapture, waitForMarkdownPaint } from './design-review-capture.ts';
import { E2E_PLUGIN_PAGES_URL, E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import allowlist from './geometry-gate-allowlist.json';
import {
  compareGeometryAllowlist,
  outOfScopeGeometryEntries,
  type GeometryGateKey,
} from './geometry-gate-allowlist.ts';
import { showcaseAddresses } from './showcase-routes.ts';

const gated = new Set([
  'identifier-proportional',
  'caption-gap',
  'glyph-off-centre',
  'primary-lighter',
  'edge-near-miss',
  'inset-uneven',
  'gap-off-scale',
  'detail-in-table',
  'selection-region',
  'control-height-mismatch',
  'off-axis-in-centred-stack',
  'row-text-off-line',
]);

const profiles = [
  { width: 1280, pointer: 'fine' },
  { width: 375, pointer: 'fine' },
  { width: 375, pointer: 'touch' },
] as const;
const entries = allowlist as readonly GeometryGateKey[];

for (const { width, pointer: profile } of profiles) {
  const touch = profile === 'touch';
  test.describe(`ready geometry at ${width}px with ${profile} pointer`, () => {
    test.use({
      hasTouch: touch,
      isMobile: touch,
      colorScheme: 'light',
      timezoneId: SAMPLE_TIME_ZONE,
    });
    for (const group of [0, 1, 2]) {
      test(`route slice ${group + 1}`, async ({ page }, testInfo) => {
        await page.clock.setFixedTime(SAMPLE_NOW);
        const world = await readSampleWorldRecords(E2E_SHOWCASE_URL);
        const routes = Object.entries(showcaseAddresses(world));
        const routePatterns = new Set(routes.map(([route]) => route));
        expect(
          outOfScopeGeometryEntries(entries, routePatterns, profiles, gated),
          'geometry allowlist entries outside the current showcase coverage',
        ).toEqual([]);
        const slice = routes.slice(
          Math.floor((group * routes.length) / 3),
          Math.floor(((group + 1) * routes.length) / 3),
        );
        await resizeAndSettle(page, { width, height: 900 });
        const observed: GeometryGateKey[] = [];
        const measures = new Map<string, string>();
        for (const [route, address] of slice) {
          const plugin = route === '/plugins/:plugin/*';
          const url = plugin
            ? E2E_PLUGIN_PAGES_URL + '/plugins/e2e-reports/overview'
            : E2E_SHOWCASE_URL + address;
          await page.goto(url);
          const main = page.locator('main.weft-shell-outlet');
          await expect(main.locator('[data-view]').first(), route).toHaveAttribute(
            'data-state',
            'ready',
          );
          if (route === '/settings/api-keys') {
            // The Settings shell is ready once access resolves. The form then loads its own data.
            await expect(
              main.getByRole('button', { name: 'Issue key', exact: true }),
            ).toBeVisible();
          }
          if (plugin) {
            await expect(
              page
                .frameLocator('iframe[title="Fixture overview"]')
                .getByRole('heading', { name: 'Fixture page panel' }),
            ).toBeVisible();
          }
          const capture = {
            route,
            state: 'ready',
            source: 'showcase',
            width,
            colorScheme: 'light',
            viewport: `${width}x900`,
          } as const;
          await waitForMarkdownPaint(page);
          await settleForCapture(page, capture);
          const facts = await measureGeometry(page);
          expect(facts.pointerCoarse, route).toBe(touch);
          const findings = auditCapture(facts, capture).filter((finding) =>
            gated.has(finding.rule),
          );
          for (const { rule, subject, measured, detail } of findings) {
            measures.set(
              JSON.stringify([route, width, profile, rule, subject]),
              detail === undefined ? measured : `${measured}; ${detail}`,
            );
          }
          observed.push(
            ...findings.map(({ rule, subject }) => ({
              route,
              width,
              pointer: profile,
              rule,
              subject,
            })),
          );
          await testInfo.attach('geometry-route', {
            body: JSON.stringify({ route, width, profile, findings }),
            contentType: 'application/json',
          });
        }
        const patterns = new Set(slice.map(([route]) => route));
        const expected = entries.filter(
          (entry) =>
            entry.width === width && entry.pointer === profile && patterns.has(entry.route),
        );
        const comparison = compareGeometryAllowlist(observed, expected);
        // The measurement is in the failure message, so a run that fails says by how much.
        const measuredUnexpected = comparison.unexpected
          .map(
            ({ route, width: observedWidth, pointer, rule, subject }) =>
              `${route} | ${rule} | ${subject} | ${measures.get(JSON.stringify([route, observedWidth, pointer, rule, subject])) ?? ''}`,
          )
          .join('\n');
        expect(comparison, measuredUnexpected).toEqual({ unexpected: [], stale: [] });
      });
    }
  });
}

test('the gate detects planted defects on a ready showcase page', async ({ page }) => {
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(E2E_SHOWCASE_URL + '/');
  await expect(page.locator('main.weft-shell-outlet [data-view]').first()).toHaveAttribute(
    'data-state',
    'ready',
  );
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(() => {
    const plant = document.createElement('section');
    plant.innerHTML = `<style>
      .gate-row { display:flex; align-items:end; gap:var(--cinder-space-2) }
      .gate-row .cinder-button { box-sizing:border-box; height:calc(2 * var(--cinder-space-4) + var(--cinder-space-3)); padding-inline:calc(var(--cinder-space-3) + var(--cinder-space-4)); border:1px solid currentColor; font:inherit }
      .gate-row .cinder-badge { font-size:var(--cinder-space-3) }
      .gate-row .caption { font-size:calc(var(--cinder-space-3) + var(--cinder-space-4) / 16) }
      .gate-grid [role=row] { display:flex; height:calc(2 * var(--cinder-space-3)) }
      .gate-grid .gate-detail, .gate-review { height:calc(6 * var(--cinder-space-4)) }
      .gate-grid [aria-selected=true], .gate-review { background:#e6f0ff }
    </style>
    <p class="gate-identifier" style="font-family:sans-serif">127.0.0.1:7233</p>
    <table class="gate-table"><tr><td>Data</td></tr></table><p class="gate-caption" style="margin-top:4px">Caption</p>
    <div class="gate-grid" role="grid"><div role="rowgroup"><div role="row" aria-selected="true"><div role="gridcell">First</div></div><div role="row"><div role="gridcell">Second</div></div><div role="row"><div role="gridcell">Third</div></div><div role="row" class="gate-detail"><div role="gridcell"><h2>Review</h2><form><input aria-label="Review"></form></div></div></div></div><aside class="gate-review">Details</aside>
    <div class="gate-row"><button class="cinder-button">Apply filters</button><span class="cinder-badge">Open</span><span class="caption">Execution status</span></div>`;
    const main = document.querySelector('main.weft-shell-outlet');
    if (!main) throw new Error('The ready showcase outlet is missing');
    main.append(plant);
  });
  const capture = {
    route: '/',
    state: 'ready',
    source: 'showcase',
    width: 1280,
    colorScheme: 'light',
    viewport: '1280x900',
  } as const;
  const findings = auditCapture(await measureGeometry(page), capture);
  expect(findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        rule: 'identifier-proportional',
        subject: 'p.gate-identifier "127.0.0.1:7233"',
      }),
      expect.objectContaining({
        rule: 'caption-gap',
        subject: 'p.gate-caption after table.gate-table',
      }),
      expect.objectContaining({ rule: 'detail-in-table', subject: 'div.gate-detail' }),
      expect.objectContaining({
        rule: 'selection-region',
        subject: expect.stringContaining('aside.gate-review shares the tint'),
      }),
    ]),
  );
  const planted = (subject: string) =>
    subject.includes('button.cinder-button and span.caption') ||
    subject.includes('button.cinder-button and span.cinder-badge');
  expect(
    findings.filter((finding) => finding.rule === 'row-text-off-line' && planted(finding.subject)),
  ).toHaveLength(2);
  await page.locator('.gate-row').evaluate((row) => {
    row.style.alignItems = 'center';
  });
  expect(
    auditCapture(await measureGeometry(page), capture).filter(
      (finding) => finding.rule === 'row-text-off-line' && planted(finding.subject),
    ),
  ).toHaveLength(0);
});
