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
    // The experiment: the table-level :has() guards become two attributes on the table.
    const tableHas = String.raw`:has\(> \.cinder-table__body > \.cinder-table__row > \.cinder-table__cell\[data-cinder-controls(?:=(?:""|''))?\]\)`;
    const negative = new RegExp(`:not\\(${tableHas}\\)`, 'g');
    const positive = new RegExp(tableHas, 'g');
    let sample = '';
    const rewrite = (group: Group): number => {
      let changed = 0;
      for (let index = group.cssRules.length - 1; index >= 0; index -= 1) {
        const rule = group.cssRules[index];
        if (rule === undefined) continue;
        if (rule instanceof CSSStyleRule) {
          if (rule.selectorText.includes(':has(> .cinder-table__body')) {
            if (sample === '') sample = rule.selectorText.slice(0, 400);
            const next = rule.cssText.replace(negative, '[data-cinder-no-controls]').replace(positive, '[data-cinder-with-controls]');
            if (next !== rule.cssText) {
              group.deleteRule(index);
              group.insertRule(next, index);
              changed += 1;
            }
          }
        } else if (rule instanceof CSSImportRule) {
          if (rule.styleSheet) changed += rewrite(rule.styleSheet);
        } else if ('cssRules' in rule) {
          changed += rewrite(rule as CSSGroupingRule);
        }
      }
      return changed;
    };
    let rewritten = 0;
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      try {
        rewritten += rewrite(sheet);
      } catch {
        // A sheet this page may not read.
      }
    }
    document.querySelector('main .cinder-table')?.setAttribute('data-cinder-no-controls', '');
    out.push(`rewrote ${rewritten} rules; sample ${sample}`);
    out.push(`after the rewrite: ${measure()}ms`);
    const remaining = new Set<string>();
    const collect = (group: Group): void => {
      for (const rule of Array.from(group.cssRules)) {
        if (rule instanceof CSSStyleRule) {
          const found = /:has\([^)]{0,80}/.exec(rule.selectorText);
          if (found) remaining.add(found[0]);
        } else if (rule instanceof CSSImportRule) {
          if (rule.styleSheet) collect(rule.styleSheet);
        } else if ('cssRules' in rule) collect(rule as CSSGroupingRule);
      }
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      try {
        collect(sheet);
      } catch {
        // A sheet this page may not read.
      }
    }
    out.push(`remaining has forms: ${[...remaining].slice(0, 12).join(' | ')}`);
    const removed = pruneAll((s) => s.includes(':has('));
    out.push(`after removing every remaining has (${removed} rules): ${measure()}ms`);
    return out;
  });
  throw new Error(`PROBE\n${report.join('\n')}`);
});
