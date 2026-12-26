/// <reference lib="dom" />
/**
 * COR-3480: every Cinder example's server HTML in a browser, with every script removed, once with
 * JavaScript off and once with it on, so nothing that only works with scripting disabled passes.
 * It judges the server rules again on the page the browser builds, and what only a browser can:
 * images and text whose computed style hides them. The rules, and how a component records that it
 * cannot meet one, are in `components/foundation/src/_internal/PLATFORM-POLICY.md`; the examples
 * and the judging are in `scripts/unhydrated-contract.ts` of the examples fixture support.
 */

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Page } from '@playwright/test';

import {
  fetchHostPage,
  openServerRenderedPage,
  serverRenderedPage,
} from '../../../examples/browser/fixture-support/scripts/server-rendered-page.ts';
import {
  BROWSER_RULES,
  compareExemptions,
  contractExamples,
  declaredExemptions,
  describeViolations,
  discoverContractComponents,
  exampleName,
  judgeDocument,
  judgeInput,
  renderContractExamples,
  violationsOf,
  type ContractComponent,
  type RenderedExample,
  type Violation,
} from '../../../examples/browser/fixture-support/scripts/unhydrated-contract.ts';

const PATH = '/server-rendered/unhydrated-contract';
// Every component's stylesheet, as an application that imports them all has them: the fixture
// host's page holds only what its own fixtures import.
const ALL_STYLES = new URL('../../src/styles/all.css', import.meta.url).pathname;

const NARROW = { width: 375, height: 812 };

/** What a finding says is hidden, without the element that hides it, which a width may change. */
const subject = ({ component, detail }: { component: string; detail: string }) =>
  `${component}: ${detail.split(' is hidden by ')[0]}`;

const directories = [...new Set(contractExamples().map(({ component }) => component))];
const exempted = declaredExemptions().filter(({ rules }) =>
  rules.some((rule) => (BROWSER_RULES as readonly string[]).includes(rule)),
);

let components: ReadonlyMap<string, ContractComponent>;
let rendered: RenderedExample[];
let hostPage: string;

// One test per directory, spread across workers; each renders the examples once for itself.
test.describe.configure({ mode: 'parallel' });

test.beforeAll(async () => {
  ({ components } = discoverContractComponents());
  const [examples, host, styles] = await Promise.all([
    renderContractExamples(components),
    fetchHostPage(),
    Bun.build({ entrypoints: [ALL_STYLES] }),
  ]);
  rendered = examples;
  const css = await Promise.all(styles.outputs.map((output) => output.text()));
  hostPage = host.replace('</head>', () => `<style>${css.join('\n')}</style></head>`);
});

async function judge(page: Page, example: RenderedExample): Promise<Violation[]> {
  if (example.html === undefined) return violationsOf(example, []);
  const path = `${PATH}/${exampleName(example.path)}`;
  await openServerRenderedPage(page, serverRenderedPage(hostPage, example.html, example.head), {
    path,
  });
  // A picture that has not arrived is not yet hidden or shown by anything.
  await page.evaluate(async () => {
    await Promise.all(
      [...document.images].map((image) => {
        image.loading = 'eager';
        return image.decode().catch(() => undefined);
      }),
    );
  });
  const input = judgeInput(example, components, true);
  const findings = await page.evaluate(judgeDocument, input);
  if (!findings.some(({ rule }) => rule === 'content-visible')) {
    return violationsOf(example, findings);
  }
  // Content one width swaps for another is not hidden: what counts is what no width shows, on a
  // phone or with the widths the example holds its components to taken away.
  const wide = page.viewportSize()!;
  await resizeAndSettle(page, NARROW);
  const atNarrow = await page.evaluate(judgeDocument, input);
  const narrow = new Set(atNarrow.map(subject));
  await resizeAndSettle(page, wide);
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>('#app [style]')) {
      for (const property of ['width', 'max-width', 'inline-size', 'max-inline-size']) {
        element.style.removeProperty(property);
      }
    }
  });
  const atFullWidth = await page.evaluate(judgeDocument, input);
  const unheld = new Set(atFullWidth.map(subject));
  return violationsOf(
    example,
    findings.filter(
      (finding) =>
        finding.rule !== 'content-visible' ||
        (narrow.has(subject(finding)) && unheld.has(subject(finding))),
    ),
  );
}

for (const javaScriptEnabled of [false, true]) {
  test.describe(`unhydrated, JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    for (const directory of directories) {
      test(`${directory}: its examples meet the unhydrated rules`, async ({ page }) => {
        const violations: Violation[] = [];
        for (const example of rendered.filter(({ component }) => component === directory)) {
          violations.push(...(await judge(page, example)));
        }
        // Another directory's examples may be what keeps an exemption needed, so none is
        // judged stale here.
        const { unexpected } = compareExemptions(violations, components, []);
        expect(describeViolations(unexpected)).toEqual([]);
      });
    }
  });
}

// Either mode keeps an exemption needed: a style may hide only with scripting off, or only on.
for (const { component, rules } of exempted) {
  test(`${component}: every browser exemption it records is still needed`, async ({ browser }) => {
    const violations: Violation[] = [];
    const needed = rules.filter((rule) => (BROWSER_RULES as readonly string[]).includes(rule));
    const showing = rendered.filter(
      (example) => example.component === component || example.tags.has(component),
    );
    const found = () =>
      needed.every((rule) =>
        violations.some((each) => each.component === component && each.rule === rule),
      );
    for (const javaScriptEnabled of [false, true]) {
      const context = await browser.newContext({ javaScriptEnabled });
      const page = await context.newPage();
      for (const example of showing) {
        if (found()) break;
        violations.push(...(await judge(page, example)));
      }
      await context.close();
    }
    const only = new Map([[component, components.get(component)!]]);
    expect(compareExemptions(violations, only, BROWSER_RULES).stale).toEqual([]);
  });
}
