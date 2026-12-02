/// <reference lib="dom" />

import { openFixture } from '@lostgradient/testing/playwright/overlay-fixture';
import { expect, test, type Page } from '@playwright/test';

const parts = [
  ['select', '.cinder-_field-chevron'],
  ['sidebar', '.cinder-sidebar'],
  ['sidebar', '.cinder-side-navigation-item__count'],
  ['sparkbar', '.cinder-sparkbar__fill'],
  ['button-group', '.cinder-button'],
  ['steps', '.cinder-steps__connector'],
  ['list-detail', '.cinder-list-detail__list'],
  ['list-detail', '.cinder-list-detail__toggle'],
  ['json-editor', '.cinder-json-editor__actions'],
  ['carousel', '.cinder-carousel__control--next svg'],
  ['disclosure', '.cinder-disclosure-trigger__chevron'],
] as const;

async function readPart(page: Page, part: string, selector: string, direction: 'ltr' | 'rtl') {
  const wrapper = page.locator(`[data-part="${part}"][data-direction="${direction}"]`);
  await expect(wrapper.locator(selector).first()).toBeVisible();
  return wrapper.evaluate(
    (container, { selector, direction }) => {
      const target = container.querySelector(selector);
      if (!target) throw new Error(`Missing part ${selector}`);
      const bounds = container.getBoundingClientRect();
      const box = target.getBoundingClientRect();
      const style = getComputedStyle(target);
      return {
        inset: direction === 'ltr' ? box.left - bounds.left : bounds.right - box.right,
        width: box.width,
        wrapperWidth: bounds.width,
        radii: [
          style.borderTopLeftRadius,
          style.borderTopRightRadius,
          style.borderBottomLeftRadius,
          style.borderBottomRightRadius,
        ],
        scale: style.transform === 'none' ? 1 : new DOMMatrixReadOnly(style.transform).a,
      };
    },
    { selector, direction },
  );
}

async function readFades(page: Page, direction: 'ltr' | 'rtl') {
  const wrapper = page.locator(`[data-part="scroll"][data-direction="${direction}"]`);
  await expect(wrapper.locator('.cinder-scroll-area')).toBeVisible();
  const styles = await wrapper.evaluate(async (container, direction) => {
    const scroller = container.querySelector<HTMLElement>('.cinder-scroll-area');
    if (!scroller) throw new Error('Missing horizontal scroller');
    const overflow = scroller.scrollWidth - scroller.clientWidth;
    if (overflow <= 0) throw new Error('Expected horizontal overflow');
    scroller.scrollLeft = (direction === 'rtl' ? -1 : 1) * (overflow / 2);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    return (['::before', '::after'] as const).map((pseudo) => {
      const style = getComputedStyle(scroller, pseudo);
      if (style.position !== 'sticky' || style.content === 'none') {
        throw new Error(`Missing sticky fade ${pseudo}`);
      }
      return {
        left: style.left,
        right: style.right,
        gradient: style.maskImage === 'none' ? style.backgroundImage : style.maskImage,
      };
    });
  }, direction);

  const session = await page.context().newCDPSession(page);
  try {
    const snapshot = await session.send('DOMSnapshot.captureSnapshot', { computedStyles: [] });
    const document = snapshot.documents[0];
    if (!document) throw new Error('Missing snapshot document');
    const { nodes, layout } = document;
    const { attributes: nodeAttributes, nodeName, parentIndex, pseudoType } = nodes;
    if (!nodeAttributes || !nodeName || !parentIndex || !pseudoType) {
      throw new Error('Incomplete DOM snapshot for rendered scroll fades');
    }
    const attributes = (index: number) => {
      const values = nodeAttributes[index] ?? [];
      const result = new Map<string, string>();
      for (let offset = 0; offset < values.length; offset += 2) {
        result.set(snapshot.strings[values[offset]!]!, snapshot.strings[values[offset + 1]!]!);
      }
      return result;
    };
    const wrapperIndex = nodeName.findIndex((_, index) => {
      const attrs = attributes(index);
      return attrs.get('data-part') === 'scroll' && attrs.get('data-direction') === direction;
    });
    const scrollerIndex = nodeName.findIndex((_, index) => {
      if (!attributes(index).get('class')?.split(/\s+/).includes('cinder-scroll-area'))
        return false;
      for (
        let parent = parentIndex[index];
        parent !== undefined && parent >= 0;
        parent = parentIndex[parent]
      ) {
        if (parent === wrapperIndex) return true;
      }
      return false;
    });
    const box = (index: number) => {
      const layoutIndex = layout.nodeIndex.indexOf(index);
      const bounds = layout.bounds[layoutIndex];
      if (index < 0 || layoutIndex < 0 || !bounds)
        throw new Error(`Missing snapshot box for node ${index}`);
      return bounds;
    };
    const wrapperBox = box(wrapperIndex);
    return (['before', 'after'] as const).map((pseudo, index) => {
      const sparseIndex = pseudoType.index.findIndex(
        (nodeIndex, entry) =>
          parentIndex[nodeIndex] === scrollerIndex &&
          snapshot.strings[pseudoType.value[entry]!] === pseudo,
      );
      if (scrollerIndex < 0 || sparseIndex < 0)
        throw new Error(`Missing snapshot pseudo box ::${pseudo}`);
      const bounds = box(pseudoType.index[sparseIndex]!);
      const [left, , width] = bounds;
      if (
        left === undefined ||
        width === undefined ||
        wrapperBox[0] === undefined ||
        wrapperBox[2] === undefined
      ) {
        throw new Error(`Incomplete snapshot box ::${pseudo}`);
      }
      return {
        ...styles[index]!,
        inset:
          direction === 'ltr' ? left - wrapperBox[0] : wrapperBox[0] + wrapperBox[2] - left - width,
        width,
      };
    });
  } finally {
    await session.detach();
  }
}

function gradientAngle(gradient: string): number {
  const direction = /^linear-gradient\(\s*(to (?:left|right)|-?[\d.]+deg),/.exec(gradient)?.[1];
  if (direction === 'to left') return 270;
  if (direction === 'to right') return 90;
  if (direction === undefined) throw new Error(`Expected an inline gradient, got ${gradient}`);
  return ((Number.parseFloat(direction) % 360) + 360) % 360;
}

for (const [language, direction] of [
  ['Arabic', 'rtl'],
  ['Latin', 'ltr'],
] as const) {
  test(`approval row follows its auto-resolved direction in ${language}`, async ({
    page,
  }, testInfo) => {
    await openFixture(page, 'rtl-logical-insets');
    const card = page.locator(`[data-approval-direction="${language}"] .cinder-approval-card`);
    const result = await card.evaluate((element) => {
      const actions = element.querySelector('.cinder-approval-card__row-actions');
      const chevron = element.querySelector('.cinder-disclosure-trigger__chevron');
      const command = element.querySelector('.cinder-approval-card__command');
      if (!actions || !chevron || !command) throw new Error('Missing approval row controls');
      const buttons = [...actions.querySelectorAll('button')].map((button) => {
        const box = button.getBoundingClientRect();
        return { text: button.textContent?.trim(), left: box.left, right: box.right };
      });
      const transform = getComputedStyle(chevron).transform;
      return {
        direction: getComputedStyle(element).direction,
        actionsDirection: getComputedStyle(actions).direction,
        commandDirection: getComputedStyle(command).direction,
        scale: transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a,
        buttons,
      };
    });
    await testInfo.attach('approval-row-direction', {
      body: JSON.stringify(result),
      contentType: 'application/json',
    });
    expect(result.direction).toBe(direction);
    expect(result.actionsDirection).toBe(direction);
    expect(result.commandDirection).toBe('ltr');
    expect(result.scale).toBe(direction === 'rtl' ? -1 : 1);
    expect(result.buttons).toHaveLength(3);
    const [note, deny, approve] = result.buttons;
    if (!note || !deny || !approve) throw new Error('Approval row lost an action');
    if (direction === 'rtl') {
      expect(note.left).toBeGreaterThan(deny.left);
      expect(deny.left).toBeGreaterThan(approve.left);
    } else {
      expect(note.left).toBeLessThan(deny.left);
      expect(deny.left).toBeLessThan(approve.left);
    }
  });
}

test('approval row stops mirroring when its Arabic question becomes empty', async ({ page }) => {
  await openFixture(page, 'rtl-logical-insets');
  const card = page.locator('[data-approval-direction="Arabic"] .cinder-approval-card');
  const readClosedChevron = () =>
    card.evaluate((element) => {
      const chevron = element.querySelector('.cinder-disclosure-trigger__chevron');
      if (!chevron) throw new Error('Missing approval disclosure chevron');
      const transform = getComputedStyle(chevron).transform;
      return {
        direction: getComputedStyle(element).direction,
        scale: transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a,
      };
    });
  await expect.poll(readClosedChevron).toEqual({ direction: 'rtl', scale: -1 });
  await page.getByRole('button', { name: 'Clear Arabic approval question' }).click();
  await expect.poll(readClosedChevron).toEqual({ direction: 'ltr', scale: 1 });
});

for (const width of [1280, 375]) {
  test.describe(`RTL logical insets at ${width}px`, () => {
    test.use({
      viewport: { width, height: 900 },
      hasTouch: width === 375,
      isMobile: width === 375,
      reducedMotion: 'reduce',
    });

    test('Cinder parts mirror on an RTL page with no RTL language', async ({ page }) => {
      await openFixture(page, 'rtl-logical-insets');
      for (const [name, angle, start, end] of [
        ['rtl-descendant', 270, true, false],
        ['ltr-island', 90, false, true],
        ['ltr-descendant', 90, false, false],
        ['local-rtl', 270, false, false],
      ] as const) {
        const mask = await page.locator(`[data-edge-case="${name}"]`).evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            image: style.maskImage,
            start: style.getPropertyValue('--_cinder-edge-fade-start').trim(),
            end: style.getPropertyValue('--_cinder-edge-fade-end').trim(),
          };
        });
        console.log('Scroll edge mask', name, mask);
        expect.soft(gradientAngle(mask.image), name).toBe(angle);
        expect.soft(mask.start === '0px', name).toBe(!start);
        expect.soft(mask.end === '0px', name).toBe(!end);
      }
      for (const [part, selector] of parts) {
        const ltr = await readPart(page, part, selector, 'ltr');
        const rtl = await readPart(page, part, selector, 'rtl');
        const label = `${part} ${selector}`;
        expect.soft(rtl.wrapperWidth, label).toBe(ltr.wrapperWidth);
        if (width === 1280) expect.soft(ltr.wrapperWidth, label).toBe(600);
        else expect.soft(ltr.wrapperWidth, label).toBeLessThanOrEqual(width);
        expect.soft(Math.abs(rtl.inset - ltr.inset), label).toBeLessThanOrEqual(1);
        expect.soft(Math.abs(rtl.width - ltr.width), label).toBeLessThanOrEqual(1);
        if (part === 'button-group') {
          const [topLeft, topRight, bottomLeft, bottomRight] = ltr.radii;
          expect.soft(topLeft).not.toBe(topRight);
          expect.soft(rtl.radii).toEqual([topRight, topLeft, bottomRight, bottomLeft]);
        }
        if (part === 'carousel' || part === 'disclosure') {
          expect.soft(ltr.scale, label).toBe(1);
          expect.soft(rtl.scale, label).toBe(-ltr.scale);
        }
      }

      const disclosure = page.locator(
        '[data-part="disclosure"][data-direction="rtl"] .cinder-disclosure-trigger',
      );
      for (const direction of ['rtl', 'ltr'] as const) {
        await disclosure.evaluate((trigger, direction) => {
          trigger.setAttribute('dir', direction);
          trigger.style.inlineSize = '1px';
          trigger.scrollIntoView({ block: 'center', inline: 'nearest' });
        }, direction);
        const rtl = direction === 'rtl';
        await expect
          .poll(
            async () => {
              const offsets = await disclosure.evaluate((trigger) => {
                const style = getComputedStyle(trigger, '::before');
                const bounds = trigger.getBoundingClientRect();
                const x = bounds.left + bounds.width / 2;
                const y = bounds.top + Math.min(2, bounds.height / 2);
                const ownsHit = (point: number) =>
                  trigger.contains(document.elementFromPoint(point, y));
                return {
                  left: Number.parseFloat(style.left) + Number.parseFloat(style.marginLeft),
                  right: Number.parseFloat(style.right) + Number.parseFloat(style.marginRight),
                  hits: [ownsHit(x - 5), ownsHit(x), ownsHit(x + 5)],
                };
              });
              console.log('Disclosure hit area', direction, offsets);
              return {
                outsideOffset: rtl ? offsets.left : offsets.right,
                extendsAtStart: (rtl ? offsets.right : offsets.left) < 0,
                hits: offsets.hits,
              };
            },
            { message: `Disclosure hit ownership and physical insets for ${direction}` },
          )
          .toEqual({
            outsideOffset: 0,
            extendsAtStart: true,
            hits: rtl ? [false, true, true] : [true, true, false],
          });
      }

      const [ltrStart, ltrEnd] = await readFades(page, 'ltr');
      const [rtlStart, rtlEnd] = await readFades(page, 'rtl');
      if (!ltrStart || !ltrEnd || !rtlStart || !rtlEnd) throw new Error('Missing inline fades');
      expect.soft(ltrStart.right).toBe('auto');
      expect.soft(ltrEnd.left).toBe('auto');
      expect.soft(rtlStart.left).toBe('auto');
      expect.soft(rtlEnd.right).toBe('auto');
      expect
        .soft([gradientAngle(ltrStart.gradient), gradientAngle(ltrEnd.gradient)])
        .toEqual([270, 90]);
      for (const [ltr, rtl] of [
        [ltrStart, rtlStart],
        [ltrEnd, rtlEnd],
      ] as const) {
        expect.soft(ltr.width).toBeGreaterThan(0);
        expect.soft(Math.abs(rtl.width - ltr.width)).toBeLessThanOrEqual(1);
        expect.soft(Math.abs(rtl.inset - ltr.inset)).toBeLessThanOrEqual(1);
        expect.soft(gradientAngle(rtl.gradient)).toBe((360 - gradientAngle(ltr.gradient)) % 360);
      }

      if (width === 375) {
        for (const direction of ['ltr', 'rtl'] as const) {
          const step = page
            .locator(
              `[data-part="pagination"][data-direction="${direction}"] .cinder-pagination__step`,
            )
            .first();
          for (const faceWidth of [36, 80]) {
            const target = await step.evaluate((element, faceWidth) => {
              element.style.width = `${faceWidth}px`;
              const face = element.getBoundingClientRect();
              const style = getComputedStyle(element, '::after');
              return {
                offset: Number.parseFloat(style.left) - Number.parseFloat(style.width) / 2,
                width: Number.parseFloat(style.width),
                faceWidth: face.width,
              };
            }, faceWidth);
            console.log('Pagination touch target', {
              direction,
              requestedFaceWidth: faceWidth,
              ...target,
            });
            expect.soft(target.width).toBeGreaterThanOrEqual(44);
            expect
              .soft(Math.abs(target.offset + target.width / 2 - target.faceWidth / 2))
              .toBeLessThanOrEqual(1);
          }
        }
      }
    });
  });
}
