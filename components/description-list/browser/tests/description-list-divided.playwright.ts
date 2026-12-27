import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureRoute } from '../../../../testing/testing/src/playwright/layout-fixture.ts';

// COR-3600: `divided={false}` draws no line between or around the rows of any variant.

const VARIANTS = [
  'default',
  'striped',
  'two-column',
  'fields',
  'framed',
  'facts',
  'grid',
  'narrow',
] as const;
const RULED: readonly string[] = ['default', 'fields', 'framed', 'facts'];

/** Every border width drawn on the list and its rows, and on the `framed` group's fill if asked. */
function lines(host: Locator, { fill }: { fill: boolean }) {
  return host.locator('.cinder-description-list').evaluate((list, includeFill) => {
    const widths = new Set<string>();
    const read = (element: Element, pseudo?: string) => {
      const style = getComputedStyle(element, pseudo);
      for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
        widths.add(style[`border${side}Width`]);
      }
    };
    read(list);
    if (includeFill) read(list, '::before');
    for (const row of list.children) read(row);
    return [...widths].toSorted();
  }, fill);
}

/** The `framed` group's own width, and the border drawn around its fill. */
function frame(host: Locator) {
  return host.locator('.cinder-description-list').evaluate((list) => {
    const style = getComputedStyle(list, '::before');
    return {
      width: list.getBoundingClientRect().width,
      border: (['Top', 'Right', 'Bottom', 'Left'] as const).map(
        (side) => style[`border${side}Width`],
      ),
    };
  });
}

/** The space between one pair's definition and the next pair's term, and inside a pair. */
function spacing(host: Locator) {
  return host.locator('.cinder-description-list__row').evaluateAll((rows) => {
    const box = (row: Element, tag: string) => row.querySelector(tag)!.getBoundingClientRect();
    return {
      between: box(rows[1]!, 'dt').top - box(rows[0]!, 'dd').bottom,
      within: box(rows[0]!, 'dd').top - box(rows[0]!, 'dt').bottom,
    };
  });
}

async function open(page: Page, colorScheme: 'light' | 'dark'): Promise<void> {
  await page.addInitScript(
    (theme) => localStorage.setItem('browser-fixture-theme', theme),
    colorScheme,
  );
  await resizeAndSettle(page, { width: 1280, height: 900 });
  await page.goto(fixtureRoute('description-list-divided'), { waitUntil: 'load' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const forcedColors of ['none', 'active'] as const) {
    test(`a list with divided={false} draws no line (${colorScheme}, forced colors ${forcedColors})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme, forcedColors });
      await open(page, colorScheme);
      for (const variant of VARIANTS) {
        // The `framed` group's border is read below: forced colors keeps one there.
        const undivided = page.getByTestId(`${variant}-undivided`);
        expect(await lines(undivided, { fill: variant !== 'framed' }), variant).toEqual(['0px']);
        const divided = page.getByTestId(`${variant}-divided`);
        expect(await lines(divided, { fill: true }), variant).toEqual(
          RULED.includes(variant) ? ['0px', '1px'] : ['0px'],
        );
      }
      const wide = page.getByTestId('framed-wide-undivided');
      expect(await lines(wide, { fill: false })).toEqual(['0px']);
      // Without forced colors the tint marks the group; with them, which drop it, a border does.
      const width = forcedColors === 'active' ? '1px' : '0px';
      const narrowFrame = await frame(page.getByTestId('framed-undivided'));
      const wideFrame = await frame(wide);
      expect(narrowFrame.width).toBeLessThan(684);
      expect(wideFrame.width).toBeGreaterThan(700);
      expect(narrowFrame.border).toEqual([width, width, width, width]);
      expect(wideFrame.border).toEqual([width, width, width, width]);
      const { between, within } = await spacing(page.getByTestId('default-undivided'));
      expect(between).toBeGreaterThanOrEqual(16);
      expect(between).toBeGreaterThan(within);
    });
  }

  test(`in ${colorScheme}, a narrow framed group with divided={false} is told from the page`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await open(page, colorScheme);
    const fills = await page
      .getByTestId('framed-undivided')
      .locator('.cinder-description-list')
      .evaluate((list) => ({
        group: getComputedStyle(list, '::before').backgroundColor,
        page: getComputedStyle(document.body).backgroundColor,
      }));
    expect(fills.group).not.toBe(fills.page);
  });

  // COR-3602: a `facts` value is the list's content, so it reads as text under its muted term.
  test(`in ${colorScheme}, only facts draws its definition in the default text colour`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await open(page, colorScheme);
    for (const variant of VARIANTS) {
      const tones = await page.getByTestId(`${variant}-divided`).evaluate((host) => {
        const probe = host.appendChild(document.createElement('span'));
        const resolve = (color: string) => {
          probe.style.color = color;
          return getComputedStyle(probe).color;
        };
        const of = (selector: string) =>
          getComputedStyle(
            host.querySelector(`${selector} .cinder-_value-text`) ?? host.querySelector(selector)!,
          ).color;
        const result = {
          term: getComputedStyle(host.querySelector('dt')!).color,
          definition: of('dd'),
          defaultText: resolve('var(--cinder-text-default)'),
          mutedText: resolve('var(--cinder-text-muted)'),
        };
        probe.remove();
        return result;
      });
      // Every other variant keeps the colour it had: these three already read as text.
      const asText = ['fields', 'framed', 'facts', 'grid'].includes(variant);
      expect.soft(tones.definition, variant).toBe(asText ? tones.defaultText : tones.mutedText);
      if (variant === 'facts') expect(tones.term).toBe(tones.mutedText);
    }
  });

  test(`in ${colorScheme}, an undivided list has bold terms above muted definitions`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await open(page, colorScheme);
    const tones = await page.getByTestId('default-undivided').evaluate((host) => {
      const probe = host.appendChild(document.createElement('span'));
      const resolve = (color: string) => {
        probe.style.color = color;
        return getComputedStyle(probe).color;
      };
      const term = getComputedStyle(host.querySelector('dt')!);
      const definition = getComputedStyle(host.querySelector('dd')!);
      const result = {
        term: term.color,
        weight: Number(term.fontWeight),
        definition: definition.color,
        defaultText: resolve('var(--cinder-text-default)'),
        mutedText: resolve('var(--cinder-text-muted)'),
      };
      probe.remove();
      return result;
    });
    expect(tones.term).toBe(tones.defaultText);
    expect(tones.weight).toBeGreaterThanOrEqual(600);
    expect(tones.definition).toBe(tones.mutedText);
    expect(tones.mutedText).not.toBe(tones.defaultText);
  });
}
