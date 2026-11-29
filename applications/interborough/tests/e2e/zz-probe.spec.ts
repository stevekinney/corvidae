/** Temporary probe: which :has rule makes a cell insertion restyle the whole table. Never merged. */
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL });

test('probe storage :has rules at 375', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto('/health/storage');
  await expect(page.locator('main tbody tr[data-cinder-row-id]').first()).toBeVisible();
  await page.waitForTimeout(8000);
  const report = await page.evaluate(() => {
    const out: string[] = [];
    const cells = [...document.querySelectorAll<HTMLElement>('main tbody td')];
    const cell = cells[20];
    if (!cell) return ['no cell'];
    const settle = () => void document.body.offsetHeight;
    const measure = (): number => {
      let total = 0;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const span = document.createElement('span');
        settle();
        cell.appendChild(span);
        let started = performance.now();
        settle();
        total += performance.now() - started;
        span.remove();
        started = performance.now();
        settle();
        total += performance.now() - started;
      }
      return Math.round((total / 6) * 10) / 10;
    };
    type Group = CSSStyleSheet | CSSGroupingRule;
    const prune = (group: Group, test: (selector: string) => boolean): number => {
      let removed = 0;
      for (let index = group.cssRules.length - 1; index >= 0; index -= 1) {
        const rule = group.cssRules[index];
        if (rule === undefined) continue;
        if (rule instanceof CSSStyleRule) {
          if (test(rule.selectorText)) {
            group.deleteRule(index);
            removed += 1;
          }
        } else if (rule instanceof CSSImportRule) {
          if (rule.styleSheet) removed += prune(rule.styleSheet, test);
        } else if ('cssRules' in rule) {
          removed += prune(rule as CSSGroupingRule, test);
        }
      }
      return removed;
    };
    const pruneAll = (test: (selector: string) => boolean): number => {
      let removed = 0;
      const sheets = [...document.styleSheets, ...document.adoptedStyleSheets];
      for (const sheet of sheets) {
        try {
          removed += prune(sheet, test);
        } catch {
          // A sheet this page may not read.
        }
      }
      return removed;
    };
    out.push(`baseline ${measure()}ms`);
    const steps: [string, (selector: string) => boolean][] = [
      ['has of a sibling or parent table', (s) => /:has\(~|:has\(> \.cinder-table\[/.test(s)],
      ['has sizing', (s) => s.includes('[data-cinder-sizing])')],
      ['has caption', (s) => s.includes(':has(caption)')],
      ['has stack-title', (s) => s.includes('th[data-cinder-stack-title])')],
      ['row has controls', (s) => s.includes(':has(> .cinder-table__cell[data-cinder-controls])')],
      [
        'table has controls',
        (s) => s.includes(':has(> .cinder-table__body > .cinder-table__row >'),
      ],
      ['any has', (s) => s.includes(':has(')],
    ];
    for (const [label, test] of steps) {
      const removed = pruneAll(test);
      out.push(`after removing ${label} (${removed} rules): ${measure()}ms`);
    }
    return out;
  });
  throw new Error(`PROBE\n${report.join('\n')}`);
});
