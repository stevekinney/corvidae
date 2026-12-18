import { chromium } from '@playwright/test';
import { describe, expect, it } from 'bun:test';

import { collectGeometryFacts } from './design-review-geometry-probe.ts';
import {
  auditCapture,
  type GeometryCapture,
  type GeometryFacts,
} from './design-review-geometry.ts';

const capture: GeometryCapture = {
  route: '/reviews',
  state: 'review',
  source: 'design-review-geometry-probe.integration.test.ts',
  width: 800,
  colorScheme: 'light',
  viewport: 'review.png',
};

const reviewForm =
  '<form><h2>Review deletion</h2><button>Cancel</button><button>Delete</button></form>';
const bodyRows = '<tr><td>First</td></tr><tr><td>Second</td></tr><tr><td>Third</td></tr>';
const tableStyles = `
  main { display: flex; align-items: start; gap: 24px; }
  table { border-collapse: collapse; }
  td { height: 24px; padding: 0; }
  form { min-height: 120px; }
  tr[aria-current="true"] { background: #e6f0ff; }
`;

describe('design-review geometry probe', () => {
  it('compares single text lines in flex and grid rows under touch emulation', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 640 },
        hasTouch: true,
        isMobile: true,
      });
      const button = '<button class="cinder-button"><span>Apply</span> filters</button>';
      const badge = '<span class="cinder-badge">Open</span>';
      const caption = '<span class="caption">Execution status</span>';
      const offLinePairs = [
        'button.cinder-button and span.caption',
        'button.cinder-button and span.cinder-badge',
      ];
      const cases = [
        { layout: 'bottom', content: button + badge + caption, subjects: offLinePairs },
        { layout: 'grid', content: button + badge + caption, subjects: offLinePairs },
        { layout: 'centre', content: button + badge + caption, subjects: [] },
        { layout: 'baseline', content: button + badge + caption, subjects: [] },
        {
          layout: 'bottom',
          content: `${button}<div class="caption"><div>Status</div><div>Current execution</div></div>`,
          subjects: [],
        },
        {
          layout: 'bottom',
          content: `<button class="cinder-button" data-cinder-icon-only aria-label="Filter">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1 1h14L8 9z"/></svg>
          </button>${caption}`,
          subjects: [],
        },
      ];
      for (const { layout, content, subjects } of cases) {
        await page.setContent(`
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            :root {
              --cinder-space-1: 0.25rem;
              --cinder-space-2: 0.5rem;
              --cinder-space-3: 0.75rem;
              --cinder-space-4: 1rem;
              --cinder-space-10: 2.5rem;
            }
            body { font: 1rem/1.25 Arial, sans-serif; }
            .row { display: flex; gap: var(--cinder-space-2); align-items: end; }
            .grid { display: grid; grid-auto-flow: column; justify-content: start; }
            .centre { align-items: center; }
            .baseline { align-items: baseline; }
            .cinder-button {
              height: calc(var(--cinder-space-10) + var(--cinder-space-1));
              padding-inline: var(--cinder-space-3);
              font: inherit;
            }
            .cinder-badge {
              padding-inline: var(--cinder-space-2);
              border-radius: var(--cinder-space-3);
              background: #ddd;
              font-size: var(--cinder-space-3);
            }
            .caption { font-size: calc(var(--cinder-space-3) + var(--cinder-space-4) / 16); }
            svg { width: var(--cinder-space-4); height: var(--cinder-space-4); }
          </style>
          <div class="row ${layout}">${content}</div>
        `);
        const facts = await page.evaluate(collectGeometryFacts);
        expect(facts.pointerCoarse).toBe(true);
        const found = auditCapture(facts, { ...capture, width: 390 }).filter(
          ({ rule }) => rule === 'row-text-off-line',
        );
        expect(found.map(({ subject }) => subject).toSorted()).toEqual(subjects);
      }
    } finally {
      await browser.close();
    }
  });

  it('measures labelled field faces rather than their shells', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 640 },
        hasTouch: true,
        isMobile: true,
      });
      await page.setContent(`
        <style>
          :root { --cinder-space-8: 2rem; --cinder-space-10: 2.5rem; }
          form { display: flex; align-items: start; }
          .face { display: block; box-sizing: border-box; height: var(--cinder-space-10); }
          .short { height: var(--cinder-space-8); }
        </style>
        <form>
          <div><label>Status</label><div class="cinder-select face"><select><option>Open</option></select></div><p>Help</p></div>
          <div class="cinder-combobox"><label>Owner</label><input class="cinder-combobox__input face"><p>Longer help text</p></div>
          <div class="cinder-multi-select"><label>Tags</label><button class="cinder-multi-select__trigger face">Tags</button><p>Help</p></div>
        </form>
      `);
      const findings = async () =>
        auditCapture(await page.evaluate(collectGeometryFacts), capture).filter(
          ({ rule }) => rule === 'control-height-mismatch',
        );
      expect(await findings()).toEqual([]);
      await page
        .locator('.cinder-multi-select__trigger')
        .evaluate((element) => element.classList.add('short'));
      const mismatched = await findings();
      expect(mismatched.map(({ measured }) => measured)).toEqual([
        'div.cinder-multi-select (32px) and div.cinder-select (40px) share a row, 8px apart in height',
      ]);
    } finally {
      await browser.close();
    }
  });

  it('compares outer painted control heights in rows under touch emulation', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 640 },
        hasTouch: true,
        isMobile: true,
      });
      const status =
        '<div class="cinder-select"><select aria-label="Status"><option>Open</option></select></div>';
      const filter = '<button class="cinder-button">Filter</button>';
      const field = '<input class="field" aria-label="Search">';
      const cases = [
        { content: status + filter, layout: '', mismatch: true },
        { content: status + filter, layout: 'compact', mismatch: false },
        { content: status + filter, layout: 'padded', mismatch: false },
        { content: status + filter, layout: 'column', mismatch: false },
        { content: `<div>${status}</div><div>${filter}</div>`, layout: 'grid', mismatch: true },
        {
          content: `<div class="cinder-segmented-control"><button>Open</button><button>Closed</button></div>${field}`,
          layout: '',
          mismatch: false,
        },
        {
          content: `<button class="cinder-chip">Open</button>${field}`,
          layout: '',
          mismatch: false,
        },
        {
          content: `<button data-cinder-icon-only aria-label="Filter">+</button>${field}`,
          layout: '',
          mismatch: false,
        },
        {
          content: `<input type="checkbox" aria-label="Archived">${filter}`,
          layout: '',
          mismatch: false,
        },
        {
          content: `<textarea aria-label="Notes" rows="4"></textarea>${filter}`,
          layout: '',
          mismatch: false,
        },
      ];
      for (const { content, layout, mismatch } of cases) {
        await page.setContent(`
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            :root {
              --cinder-space-2: 0.5rem;
              --cinder-space-8: 2rem;
              --cinder-space-10: 2.5rem;
              --cinder-space-12: 3rem;
            }
            form { display: flex; align-items: center; gap: var(--cinder-space-2); }
            form.column { flex-direction: column; }
            form.grid { display: grid; grid-template-columns: auto auto; justify-content: start; }
            button, input, .cinder-select, .cinder-segmented-control { box-sizing: border-box; }
            .cinder-select { display: flex; align-items: center; height: var(--cinder-space-12); }
            button, .compact .cinder-select { height: var(--cinder-space-8); }
            .padded .cinder-select {
              background: ButtonFace padding-box;
              border-block: var(--cinder-space-2) solid transparent;
            }
            .cinder-segmented-control, .field { height: var(--cinder-space-10); }
            .cinder-chip, [data-cinder-icon-only] { height: calc(3 * var(--cinder-space-2)); }
            textarea { height: var(--cinder-space-12); }
          </style>
          <form class="${layout}">${content}</form>
        `);
        const facts = await page.evaluate(collectGeometryFacts);
        expect(facts.pointerCoarse).toBe(true);
        const findings = auditCapture(facts, { ...capture, width: 390 }).filter(
          ({ rule }) => rule === 'control-height-mismatch',
        );
        expect(findings.map(({ measured }) => measured)).toEqual(
          mismatch
            ? [
                'button.cinder-button (32px) and div.cinder-select (48px) share a row, 16px apart in height',
              ]
            : [],
        );
      }
    } finally {
      await browser.close();
    }
  });

  it('does not pair a control with a full list row as side-by-side controls', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      const mismatches = async () =>
        auditCapture(await page.evaluate(collectGeometryFacts), capture)
          .filter(({ rule }) => rule === 'control-height-mismatch')
          .map(({ measured }) => measured);
      const styles = `
        <style>
          div { display: flex; align-items: center; gap: 8px; }
          button, input { box-sizing: border-box; height: 32px; }
          .cinder-button { height: 32px; }
          .cinder-_row-item, .cinder-selectable-row__primary { height: 64px; flex: 1; }
        </style>
      `;
      // A row-sized button spanning a list row shares a flex line with a control, but they are not
      // side by side.
      await page.setContent(`${styles}
        <div>
          <button class="cinder-_row-item">Row</button>
          <input class="cinder-input" aria-label="Name" />
          <button class="cinder-selectable-row__primary">Primary</button>
        </div>
      `);
      expect(await mismatches()).toEqual([]);

      // A sidebar's button and a page's button share the shell's grid but are not one row.
      await page.setContent(`${styles}
        <div style="display: grid; grid-template-columns: 200px 1fr">
          <aside><button>New chat</button></aside>
          <main><button class="cinder-button" style="height: 24px">Edit</button></main>
        </div>
      `);
      expect(await mismatches()).toEqual([]);

      // A header laid over a scrolling timeline shares its flex parent with the timeline's controls,
      // but where they land beside each other is the scroll position and not a row.
      await page.setContent(`${styles}
        <section style="position: relative; display: flex; flex-direction: column">
          <header style="position: absolute; top: 0"><button class="cinder-button" style="height: 24px">Menu</button></header>
          <div style="overflow-y: auto; height: 120px; display: block">
            <button class="cinder-button" style="height: 36px; margin-top: 4px">Earlier</button>
            <div style="height: 300px"></div>
          </div>
        </section>
      `);
      expect(await mismatches()).toEqual([]);

      // Two real controls of different heights in one line are still reported.
      await page.setContent(`${styles}
        <div>
          <button class="cinder-button">Save</button>
          <button class="cinder-button" style="height: 48px">Cancel</button>
        </div>
      `);
      expect(await mismatches()).toEqual([
        'button.cinder-button (32px) and button.cinder-button (48px) share a row, 16px apart in height',
      ]);
    } finally {
      await browser.close();
    }
  });

  it('flags solitary off-axis actions in centred stacks and passes shared bands', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 640 },
        hasTouch: true,
        isMobile: true,
      });
      const title = '<h2>No goals match</h2>';
      const message = '<p>Try changing your filters.</p>';
      const action = '<button class="cinder-button">Clear filters</button>';
      const link = '<a href="#" role="button">Clear filters</a>';
      const cases = [
        {
          layout: 'text-centred',
          content: `${title}${message}<div>${action}</div>`,
          subject: 'button.cinder-button in section.text-centred',
        },
        {
          layout: 'text-centred',
          content: `${title}${message}<div class="centred">${action}</div>`,
          subject: null,
        },
        {
          layout: 'text-centred',
          content: `<div class="header">${title}${action}</div>${message}`,
          subject: null,
        },
        {
          layout: 'text-centred',
          content: `${title}<div>${action}<span class="decoration" aria-hidden="true"></span></div>`,
          subject: null,
        },
        {
          layout: 'text-centred',
          content: `<h2>No <em>goals</em> match</h2><div>${action}</div>`,
          subject: 'button.cinder-button in section.text-centred',
        },
        {
          layout: 'left-aligned',
          content: `${title}${message}<div>${action}</div>`,
          subject: null,
        },
        { layout: 'text-centred', content: `<div>${action}</div>`, subject: null },
        {
          layout: 'column',
          content: `${title}${message}<div>${link}</div>`,
          subject: 'a in section.column',
        },
        {
          layout: 'column',
          content: `${title}<div><a href="#" class="link-button">Clear filters</a></div>`,
          subject: 'a.link-button in section.column',
        },
        {
          layout: 'grid',
          content: `${title}${message}<div>${action}</div>`,
          subject: 'button.cinder-button in section.grid',
        },
      ];
      for (const { layout, content, subject } of cases) {
        await page.setContent(`
          <meta name="viewport" content="width=device-width, initial-scale=1">
          <style>
            :root { --cinder-space-4: 1rem; --cinder-space-8: 2rem; }
            section { padding-inline-start: var(--cinder-space-4); }
            .text-centred { text-align: center; }
            .column { display: flex; flex-direction: column; align-items: center; }
            .grid { display: grid; justify-items: center; }
            section > div { width: 100%; display: flex; justify-content: end; }
            section > .centred { justify-content: center; }
            .header { position: relative; justify-content: center; }
            .header button { position: absolute; inset-inline-end: 0; align-self: center; }
            button, a[role="button"], .decoration { block-size: var(--cinder-space-8); }
            .decoration { inline-size: var(--cinder-space-8); background: currentColor; }
          </style>
          <section class="${layout}">${content}</section>
        `);
        const findings = auditCapture(await page.evaluate(collectGeometryFacts), {
          ...capture,
          width: 390,
        }).filter(({ rule }) => rule === 'off-axis-in-centred-stack');
        expect(findings.map((finding) => finding.subject)).toEqual(
          subject === null ? [] : [subject],
        );
      }
    } finally {
      await browser.close();
    }
  });

  it('reports an expanded selected body row and passes the same review beside the table', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      const findings = async () =>
        auditCapture(await page.evaluate(collectGeometryFacts), capture)
          .filter(({ rule }) => rule === 'detail-in-table' || rule === 'selection-region')
          .map(({ rule, subject }) => [rule, subject]);

      await page.setContent(`
        <style>${tableStyles}</style>
        <main><table><tbody>${bodyRows}
          <tr class="review" aria-current="true"><td>${reviewForm}</td></tr>
        </tbody></table></main>
      `);
      expect(await findings()).toEqual([
        ['detail-in-table', 'tr.review'],
        ['selection-region', 'tr.review'],
      ]);

      await page.setContent(`
        <style>${tableStyles}</style>
        <main><table><tbody>${bodyRows}
          <tr class="review" aria-current="true"><td>Selected</td></tr>
        </tbody></table><aside>${reviewForm}</aside></main>
      `);
      expect(await findings()).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('excludes native column headings from the body peers and keeps a row heading', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      await page.setContent(`
        <style>
          :root { --cinder-space-6: 1.5rem; --cinder-space-8: 2rem; }
          table { border-collapse: collapse; }
          th, td { block-size: var(--cinder-space-6); padding: 0; }
          thead th, .columns th, .detail td { block-size: calc(4 * var(--cinder-space-8)); }
        </style>
        <table>
          <thead><tr><th colspan="2">Schedules</th></tr></thead>
          <tbody>
            <tr class="columns"><th>Name</th><th>Status</th></tr>
            <tr class="row-heading"><th scope="row">First</th><td>Active</td></tr>
            <tr><th>Second</th><td>Active</td></tr>
            <tr><td>Third</td><td>Paused</td></tr>
            <tr class="detail"><td colspan="2">${reviewForm}</td></tr>
          </tbody>
        </table>
      `);
      const findings = async () =>
        auditCapture(await page.evaluate(collectGeometryFacts), capture)
          .filter(({ rule }) => rule === 'detail-in-table')
          .map(({ subject }) => subject);

      expect(await findings()).toEqual(['tr.detail']);
      await page.locator('.row-heading').evaluate((row) => row.remove());
      expect(await findings()).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('skips a tall stacked card with two actions at 375 pixels', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 640 } });
      await page.setContent(`
        <style>
          ${tableStyles}
          @media (max-width: 480px) {
            table, tbody, tr, td { display: block; }
            td { height: auto; width: 120px; line-height: 24px; }
          }
        </style>
        <table><tbody>${bodyRows}
          <tr class="card"><td>A description that wraps across several lines on the phone.
            <button>Edit</button><button>Delete</button>
          </td></tr>
        </tbody></table>
      `);
      const facts = await page.evaluate(collectGeometryFacts);
      expect(facts.detailRows).toEqual([]);
      expect(
        auditCapture(facts, { ...capture, width: 375 }).filter(
          ({ rule }) => rule === 'detail-in-table',
        ),
      ).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('compares a pressed selectable row with its matching regions and ignores a toolbar toggle', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      const findings = (facts: GeometryFacts) =>
        auditCapture(facts, capture)
          .filter(({ rule }) => rule === 'selection-region')
          .map(({ subject }) => subject);
      const styles = `
        <style>
          :root { --cinder-space-1: 0.25rem; --cinder-space-6: 1.5rem; --cinder-space-8: 2rem; }
          .cinder-selectable-row, .tint { background: #e6f0ff; }
          button, li, nav a {
            box-sizing: border-box;
            height: calc(var(--cinder-space-8) - var(--cinder-space-1) / 2);
          }
          nav a { display: block; }
          aside { height: calc(3 * var(--cinder-space-8) + var(--cinder-space-1)); }
          .short { height: var(--cinder-space-6); }
          .hidden { visibility: hidden; }
        </style>
      `;

      await page.setContent(`${styles}
        <button class="cinder-selectable-row" aria-pressed="true">Review</button>
        <aside class="short tint">Short matching box</aside>
        <aside class="hidden tint">Hidden matching box</aside>
        <aside class="tint">${reviewForm}</aside>
        <aside class="second tint">Another review region</aside>
      `);
      expect(findings(await page.evaluate(collectGeometryFacts))).toEqual([
        'aside.tint shares the tint of button.cinder-selectable-row',
        'aside.second shares the tint of button.cinder-selectable-row',
      ]);

      await page.setContent(`${styles}
        <nav><a class="tint" aria-current="true" href="#">Current</a><a href="#">Other</a></nav>
        <ul><li>First</li><li class="tint item--selected" data-cinder-selected>Selected</li></ul>
        <aside>${reviewForm}</aside>
      `);
      const selected = await page.evaluate(collectGeometryFacts);
      expect(selected.selectedRows?.map(({ name }) => name)).toEqual(['a.tint', 'li.tint']);
      expect(findings(selected)).toEqual([]);

      await page.setContent(`${styles}
        <button class="tint" aria-pressed="true">Toolbar toggle</button>
        <aside class="tint">${reviewForm}</aside>
      `);
      const toolbar = await page.evaluate(collectGeometryFacts);
      expect(toolbar.selectedRows).toEqual([]);
      expect(findings(toolbar)).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('counts open rows without mistaking an expanded disclosure for selection', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      await page.setContent(`
        <style>
          .approval-said span { display: block; height: 24px; }
          .approval-said [data-cinder-open] { height: 96px; }
          li { height: 30px; }
          li[data-cinder-open] { height: 96px; }
        </style>
        <div class="approval-said"><span>Said</span><span data-cinder-open>Expanded quote</span></div>
        <ul><li>First</li><li class="open-row" data-cinder-open>Open row</li><li>Last</li></ul>
      `);
      const facts = await page.evaluate(collectGeometryFacts);
      expect(facts.selectedRows?.map(({ name }) => name)).toEqual(['li.open-row']);
      expect(
        auditCapture(facts, capture)
          .filter(({ rule }) => rule === 'selection-region')
          .map(({ subject }) => subject),
      ).toEqual(['li.open-row']);
    } finally {
      await browser.close();
    }
  });

  it('ignores transparent tint matches while still reporting an oversized selected row', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      await page.setContent(`
        <style>
          li { height: 30px; background: transparent; }
          aside { height: 100px; background: transparent; }
        </style>
        <ul>
          <li>First</li><li class="chosen" data-cinder-selected>Selected</li><li>Last</li>
        </ul>
        <aside>Review panel</aside>
      `);
      const findings = async () =>
        auditCapture(await page.evaluate(collectGeometryFacts), capture)
          .filter(({ rule }) => rule === 'selection-region')
          .map(({ subject, measured }) => ({ subject, measured }));
      const facts = await page.evaluate(collectGeometryFacts);
      expect(facts.selectedRows).toMatchObject([
        { name: 'li.chosen', height: 30, siblingMedian: 30, regions: [] },
      ]);
      expect(await findings()).toEqual([]);

      await page.locator('li.chosen').evaluate((row) => {
        row.style.height = '100px';
      });
      expect(await findings()).toEqual([
        {
          subject: 'li.chosen',
          measured: 'selected row is 100px tall, sibling rows have a 30px median',
        },
      ]);
    } finally {
      await browser.close();
    }
  });

  it('does not judge a selected segment against page regions that share its raised fill', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      const styles = `
        <style>
          body { margin: 0; }
          .track { background: rgb(230, 230, 230); display: inline-flex; }
          .cinder-segmented-control-option { height: 28px; background: transparent; }
          .cinder-segmented-control-option[data-cinder-selected] { background: rgb(255, 255, 255); }
          aside { height: 100px; background: rgb(255, 255, 255); }
          li { height: 30px; background: transparent; }
          li.chosen { background: rgb(255, 255, 255); }
        </style>
      `;
      const subjects = async () =>
        auditCapture(await page.evaluate(collectGeometryFacts), capture)
          .filter(({ rule }) => rule === 'selection-region')
          .map(({ subject }) => subject);

      // The page itself is drawn on the raised fill, as the app's body is.
      await page.setContent(`${styles}<style>body { background: rgb(255, 255, 255); }</style>
        <div class="track cinder-segmented-control">
          <button class="cinder-segmented-control-option" data-cinder-selected>One</button>
          <button class="cinder-segmented-control-option">Two</button>
        </div>
        <aside>Settings form</aside>
      `);
      expect(await subjects()).toEqual([]);

      // A selected list row whose tint matches a taller region is still reported.
      await page.setContent(`${styles}
        <ul><li>First</li><li class="chosen" data-cinder-selected>Selected</li><li>Last</li></ul>
        <aside>Review panel</aside>
      `);
      expect(await subjects()).toEqual(['aside shares the tint of li.chosen']);
    } finally {
      await browser.close();
    }
  });

  it('leaves a disclosure trigger chevron on its first line, as the control is designed', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      await page.setContent(`
        <style>
          body { margin: 0; font: 14px/20px sans-serif; }
          .row { display: flex; align-items: flex-start; gap: 8px; width: 200px; }
          .row svg { width: 14px; height: 14px; flex: none; }
        </style>
        <button class="cinder-disclosure-trigger row">
          <svg class="cinder-disclosure-trigger__chevron"></svg>
          <span>A label long enough that it wraps onto a second line in two hundred pixels</span>
        </button>
        <button class="row">
          <svg class="cinder-grouped-list-item__chevron"></svg>
          <span>A label long enough that it wraps onto a second line in two hundred pixels</span>
        </button>
      `);
      const facts = await page.evaluate(collectGeometryFacts);
      expect(facts.chevrons.map(({ name }) => name)).toEqual([
        'svg.cinder-grouped-list-item__chevron',
      ]);
    } finally {
      await browser.close();
    }
  });

  it('measures identifier typeface, caption gaps and disclosure chevron centring', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
      await page.setContent(`
        <style>
          :root {
            --cinder-space-1: 0.25rem; --cinder-space-2: 0.5rem; --cinder-space-3: 0.75rem; --cinder-space-4: 1rem;
            --cinder-font-mono: ui-monospace, monospace;
          }
          body { margin: 0; font: 14px/20px sans-serif; }
          .copyable { font-family: var(--cinder-font-mono); }
          .panel { --cinder-font-mono: 'Courier New', monospace; font-family: var(--cinder-font-mono); }
          ul { margin: 0; padding: 0; list-style: none; }
          .row { display: flex; align-items: flex-start; gap: 8px; padding: 8px; }
          .row.centred { align-items: center; }
          .text { display: flex; flex-direction: column; flex: 1; }
          .row span.cinder-grouped-list-item__chevron { width: 16px; height: 16px; display: block; }
          .row svg { width: 16px; height: 16px; }
          .gap-1 { margin-top: var(--cinder-space-1); }
          .gap-3 { margin-top: var(--cinder-space-3); }
          .gap-4px { margin-top: 4px; }
        </style>
        <p id="plain">127.0.0.1:7233</p>
        <p id="copy" class="copyable">127.0.0.1:7233</p>
        <p class="panel">~/work/project/file.ts</p>
        <p>namespace.delete</p>
        <p>01ARZ3NDEKTSV4RRFFQ69G5FAV</p>
        <p>Ordinary prose, no identifier here.</p>
        <table id="t4"><tr><td>a</td></tr></table><p class="gap-4px">Four</p>
        <table id="t1"><tr><td>a</td></tr></table><p class="gap-1">Space one</p>
        <table id="t3"><tr><td>a</td></tr></table><p class="gap-3">Space three</p>
        <ul>
          <li class="row" id="top"><div class="text"><span>Title</span><span>Second line</span></div><span class="cinder-grouped-list-item__chevron"><svg></svg></span></li>
          <li class="row centred" id="middle"><div class="text"><span>Title</span><span>Second line</span></div><span class="cinder-grouped-list-item__chevron"><svg></svg></span></li>
          <li class="row" id="leading"><span class="cinder-grouped-list-item__leading"><svg></svg></span><div class="text"><span>Title</span><span>Second line</span></div><span class="cinder-grouped-list-item__value"><svg></svg></span></li>
          <li class="row" id="single"><div class="text"><span>Title</span></div><span class="cinder-grouped-list-item__chevron"><svg></svg></span></li>
        </ul>
      `);

      const facts = await page.evaluate(collectGeometryFacts);

      const family = (text: string, name: string): string | undefined =>
        facts.identifiers.find((entry) => entry.text === text && entry.name === name)?.family;
      const flagged = facts.identifiers.filter((entry) => entry.family !== entry.mono);
      expect(flagged.map((entry) => entry.text)).toEqual([
        '127.0.0.1:7233',
        'namespace.delete',
        '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      ]);
      expect(family('127.0.0.1:7233', 'p')).toBe('sans-serif');
      expect(family('127.0.0.1:7233', 'p.copyable')).toBe('ui-monospace');
      expect(facts.identifiers.map((entry) => entry.text)).not.toContain('Ordinary prose');
      const panel = facts.identifiers.find((entry) => entry.text === '~/work/project/file.ts');
      expect(panel?.mono).toBe('courier new');
      expect(panel?.family).toBe(panel?.mono);

      const gaps = facts.captionGaps.map((entry) => [entry.sample, entry.gap]);
      expect(gaps).toEqual([
        ['Four', 4],
        ['Space one', 4],
        ['Space three', 12],
      ]);
      expect(facts.captionGaps[0]?.minimum).toBe(8);

      // The one-line row and the rows with no chevron class report nothing.
      expect(facts.chevrons).toHaveLength(2);
      expect(facts.chevrons.map((entry) => entry.name)).toEqual([
        'span.cinder-grouped-list-item__chevron',
        'span.cinder-grouped-list-item__chevron',
      ]);
      const [top, middle] = facts.chevrons;
      expect(Math.abs(top?.offset ?? 0)).toBeGreaterThan(1);
      expect(Math.abs(middle?.offset ?? 99)).toBeLessThanOrEqual(1);
      expect(top?.lines).toBe(2);
    } finally {
      await browser.close();
    }
  });

  it('measures an identifier that CopyableValue splits across inline elements', async () => {
    const stylesheet = await Bun.file(
      new URL(
        '../../../components/copyable-value/src/components/copyable-value/copyable-value.css',
        import.meta.url,
      ),
    ).text();
    // The markup `copyable-value.svelte` renders for `127.0.0.1:7233`: a part ends after a colon, a
    // piece after a dot, and the last character travels with the copy control in `__end`.
    const copyableValue = (style: string): string => `
      <span class="cinder-copyable-value" ${style}><span class="cinder-copyable-value__part"><span class="cinder-copyable-value__piece">127.</span><span class="cinder-copyable-value__piece">0.</span><span class="cinder-copyable-value__piece">0.</span><span class="cinder-copyable-value__piece">1:</span></span><span class="cinder-copyable-value__part">723<span class="cinder-copyable-value__end">3<span class="cinder-copyable-value__control"><button class="cinder-copy-button" data-cinder-appearance="inline" aria-label="Copy"><svg width="12" height="12"></svg></button></span></span></span></span>`;
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      await page.setContent(`
        <style>
          :root { --cinder-font-mono: ui-monospace, monospace; }
          body { margin: 0; font: 14px/20px sans-serif; }
        </style>
        <p id="mono">${copyableValue('')}</p>
        <p id="proportional">${copyableValue('style="font-family: sans-serif"')}</p>
        <p>12:30</p><p>10:45</p><p>9:05</p>
        <p>localhost:3000</p><p>127.0.0.1:8080</p><p>api.example.com:443</p>
      `);
      await page.addStyleTag({ content: stylesheet });
      const facts = await page.evaluate(collectGeometryFacts);

      const split = facts.identifiers.filter((entry) => entry.text === '127.0.0.1:7233');
      expect(split.map((entry) => [entry.name, entry.family === entry.mono])).toEqual([
        ['span.cinder-copyable-value', true],
        ['span.cinder-copyable-value', false],
      ]);
      expect(split[0]?.family).toBe('ui-monospace');
      expect(split[1]?.family).toBe('sans-serif');
    } finally {
      await browser.close();
    }
  });

  it('reads a host and port as an identifier and a clock time as prose', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      await page.setContent(`
        <style>:root { --cinder-font-mono: ui-monospace, monospace; }</style>
        <p>12:30</p><p>10:45</p><p>9:05</p>
        <p>localhost:3000</p><p>127.0.0.1:8080</p><p>api.example.com:443</p>
      `);
      const facts = await page.evaluate(collectGeometryFacts);
      expect(facts.identifiers.map((entry) => entry.text)).toEqual([
        'localhost:3000',
        '127.0.0.1:8080',
        'api.example.com:443',
      ]);
    } finally {
      await browser.close();
    }
  });

  it('separates a transparent touch border from the painted control face', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 640 } });
      await page.setContent(`
        <main>
          <div class="scrollport">
            <button class="cinder-button button-size-small button-variant-primary" aria-label="Padding face">Padding face</button>
          </div>
          <select class="cinder-select select-size-medium select-variant-ghost" aria-label="Filter">
            <option>All</option>
          </select>
        </main>
        <style>
          button {
            width: 120px;
            height: 44px;
            border: 8px solid transparent;
            background: #f00;
            background-clip: padding-box;
          }
          .scrollport { width: 160px; height: 44px; overflow: hidden; }
        </style>
      `);

      const facts = await page.evaluate(collectGeometryFacts);
      const control = facts.controls.find(
        (candidate) => candidate.accessibleLabel === 'Padding face',
      );
      expect(control?.layout.height).toBe(44);
      expect(control?.rect.height).toBe(28);
      expect(control?.hit.height).toBe(44);
      expect(control?.name).toBe('button.cinder-button[size=small]');
      expect(control?.variant).toBe('primary');
      const select = facts.controls.find((candidate) => candidate.accessibleLabel === 'Filter');
      expect(select?.name).toBe('select.cinder-select[size=medium]');
      expect(select?.variant).toBe('ghost');
    } finally {
      await browser.close();
    }
  });

  // COR-3012: a 17px disclosure whose 44px target reaches only upward (Cinder keeps the action
  // below it usable). The probe samples that rectangle, not 22px either side of the painted center.
  it('probes the edges of a directional hit area and still reports what covers it', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 375, height: 640 },
        hasTouch: true,
        isMobile: true,
      });
      const control = (label: string, className: string, top: number) =>
        `<button class="${className}" aria-label="${label}" style="top: ${top}px">${label}</button>`;
      await page.setContent(`
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <main>
          ${control('Directional', 'upward', 100)}
          <div class="field" style="top: 117px"></div>
          ${control('Covered above', 'upward', 220)}
          <button class="cover" aria-label="Neighbor" style="top: 190px"></button>
          ${control('Covered by a surface', 'upward', 320)}
          <div class="field" style="top: 292px; height: 14px; z-index: 1"></div>
          ${control('Centered', 'centered', 420)}
          ${control('Short', 'short', 520)}
        </main>
        <style>
          body { margin: 0; }
          button, .field { position: absolute; left: 40px; width: 200px; margin: 0; padding: 0; border: 0; }
          button { height: 17px; font-size: 12px; line-height: 17px; }
          .field { height: 60px; background: #ddd; }
          .upward::before { content: ''; position: absolute; inset: -27px 0 0 0; }
          .centered::before { content: ''; position: absolute; inset: -13.5px 0; }
          .cover { height: 14px; z-index: 1; }
        </style>
      `);

      const facts = await page.evaluate(collectGeometryFacts);
      const named = (label: string) =>
        facts.controls.find((candidate) => candidate.accessibleLabel === label);
      expect(named('Directional')?.rect.height).toBe(17);
      expect(named('Directional')?.hit.height).toBe(44);
      expect(named('Directional')?.unreached).toEqual([]);
      expect(named('Covered above')?.unreached).toEqual([
        expect.stringMatching(/^above \(reaches button\.cover\)$/),
      ]);
      expect(named('Covered by a surface')?.unreached).toEqual([
        expect.stringMatching(/^above \(reaches div\.field\)$/),
      ]);
      expect(named('Centered')?.unreached).toEqual([]);
      expect(named('Short')?.hit.height).toBe(17);

      const findings = auditCapture(facts, { ...capture, width: 375 });
      const about = (label: string) =>
        findings
          .filter((finding) => finding.measured.startsWith(`"${label}"`))
          .map((finding) => finding.rule);
      expect(about('Directional')).not.toContain('hit-unreached');
      expect(about('Directional')).not.toContain('target-undersized');
      expect(about('Covered above')).toContain('hit-unreached');
      expect(about('Short')).toContain('target-undersized');
    } finally {
      await browser.close();
    }
  });

  it('measures a tooltip a hover opens, and nothing when none is visible', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
      await page.setContent(`
        <main>
          <button id="near" aria-describedby="near-tip">Near</button>
          <div role="tooltip" id="near-tip" class="near">Beside its row</div>
          <button id="far" aria-describedby="far-tip">Far</button>
          <div role="tooltip" id="far-tip" class="far">A hundred pixels off</div>
        </main>
        <style>
          main { padding: 120px 40px; }
          button { display: block; width: 100px; height: 32px; margin-bottom: 150px; }
          [role='tooltip'] { position: absolute; visibility: hidden; padding: 4px; }
          .near { left: 48px; top: 164px; }
          .far { left: 48px; top: 450px; }
          #near:hover + .near, #far:hover ~ .far { visibility: visible; }
        </style>
      `);
      const rested = await page.evaluate(collectGeometryFacts);
      expect(rested.tooltips).toEqual([]);

      await page.hover('#near');
      const nearFacts = await page.evaluate(collectGeometryFacts);
      const near = nearFacts.tooltips;
      expect(near).toHaveLength(1);
      expect(near[0]?.verticalGap).toBeLessThanOrEqual(16);

      await page.hover('#far');
      const farFacts = await page.evaluate(collectGeometryFacts);
      const far = farFacts.tooltips;
      expect(far).toHaveLength(1);
      expect(far[0]?.verticalGap).toBeGreaterThan(16);
    } finally {
      await browser.close();
    }
  });

  it('reads how strongly a fill or an outline reads against the parent', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 600, height: 400 } });
      await page.setContent(`
        <div class="row">
          <button class="cinder-button button-variant-soft-danger" aria-label="Soft">Soft</button>
          <button class="cinder-button button-variant-secondary" aria-label="Outlined">Outlined</button>
        </div>
        <style>
          .row { background: #fff; }
          .button-variant-soft-danger { background: rgba(255, 0, 0, 0.1); border: 0; }
          .button-variant-secondary { background: transparent; border: 1px solid #333; }
        </style>
      `);
      const facts = await page.evaluate(collectGeometryFacts);
      const soft = facts.controls.find((control) => control.accessibleLabel === 'Soft');
      const outlined = facts.controls.find((control) => control.accessibleLabel === 'Outlined');
      expect(soft?.weight?.outlined).toBe(false);
      expect(outlined?.weight?.outlined).toBe(true);
      expect(soft?.weight?.contrast).toBeLessThan(outlined?.weight?.contrast ?? 0);
    } finally {
      await browser.close();
    }
  });
});
