/**
 * Resizes the viewport and waits until the page's own width rules apply, so geometry read after it
 * is the settled layout at that width.
 *
 * `page.setViewportSize` returns once the viewport has the new size, but for a few tens of
 * milliseconds after it the page lays out at the new width while its stylesheets still apply the
 * old width's media rules: at 320 the outlet kept its desktop 24px gutter (not the phone's 16px) and
 * the top bar its desktop search, so a row's first line was 220px, not 236px, and a time that fits
 * at a settled 320 wrapped under its title (COR-2725, `home-activity.spec.ts` "activity times"). The
 * JS media queries had already switched and a frame can paint the old state, so waiting a frame is
 * not enough.
 *
 * The wait asks the stylesheet, not a number written here: the shell outlet's gutter,
 * `--weft-outlet-gutter`, is set by its own media block (`foundation.css`). The page's rules are read
 * from the CSSOM, the last rule for the outlet that sets the property and whose `@media` conditions
 * all match now, and the outlet's own resolved gutter must equal what that rule gives. That names
 * neither the gutter's value nor a breakpoint, so a change to either keeps the wait right. A
 * property the stylesheet stopped setting leaves nothing to wait for, and the wait ends at once.
 */
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** The outlet's resolved gutter against the gutter its matching rule gives, in pixels. */
async function gutters(
  page: Page,
  width: number,
): Promise<{ readonly now: number; readonly expected: number }> {
  return page.evaluate((viewportWidth) => {
    const outlet = document.querySelector<HTMLElement>('.weft-shell-outlet');
    const property = '--weft-outlet-gutter';
    // The media queries themselves lag the resize too: until they report the new width, the rule
    // they pick is the old width's, and a gutter that agrees with it proves nothing. This holds on
    // a page with no shell outlet as well (a fixture, a component page, a page not yet loaded).
    if (!matchMedia(`(width: ${String(viewportWidth)}px)`).matches) {
      // A mobile context lays a page with no viewport meta out at 980px whatever the viewport is
      // (about:blank before a `goto`), so its width queries can never report the new width: there
      // is no layout at that width to wait for.
      if (document.querySelector('meta[name="viewport"]') === null && outlet === null) {
        return { now: 0, expected: 0 };
      }
      return { now: 0, expected: -1 };
    }
    if (outlet === null) return { now: 0, expected: 0 };
    const matches = (rule: CSSRule): boolean => {
      for (let parent = rule.parentRule; parent !== null; parent = parent.parentRule) {
        if (parent instanceof CSSMediaRule && !matchMedia(parent.conditionText).matches) {
          return false;
        }
        if (parent instanceof CSSSupportsRule && !CSS.supports(parent.conditionText)) return false;
      }
      return true;
    };
    let declared: string | undefined;
    const visit = (rules: CSSRuleList): void => {
      for (const rule of rules) {
        if (rule instanceof CSSStyleRule) {
          const value = rule.style.getPropertyValue(property);
          if (value !== '' && matches(rule) && outlet.matches(rule.selectorText)) declared = value;
        } else if ('cssRules' in rule) {
          visit((rule as CSSGroupingRule).cssRules);
        }
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        visit(sheet.cssRules);
      } catch {
        // A cross-origin sheet cannot be read; the page's own are.
      }
    }
    const measure = (value: string): number => {
      const probe = document.createElement('div');
      probe.style.cssText = `position:absolute;visibility:hidden;inline-size:${value}`;
      outlet.append(probe);
      const pixels = probe.getBoundingClientRect().width;
      probe.remove();
      return pixels;
    };
    const now = measure(`var(${property})`);
    return { now, expected: declared === undefined ? now : measure(declared) };
  }, width);
}

/** Sets the viewport and waits until the page's width rules apply at that size. */
export async function resizeAndSettle(
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await page.setViewportSize(size);
  await expect
    .poll(
      async () => {
        const { now, expected } = await gutters(page, size.width);
        return Math.abs(now - expected) < 0.5;
      },
      { message: `the width rules for ${String(size.width)}px did not apply` },
    )
    .toBe(true);
  // The rules apply in one style pass, but what the page builds from the width in script (a layout a
  // media listener switches, an effect that follows it) lands a frame or two later. Two frames after
  // the rules apply, the DOM those rules style has caught up as well. The frames are counted on the
  // document timeline, by an animation of one millisecond that has no target: a test that stopped
  // the page's clock (`freezePageTimers`) stops its `requestAnimationFrame` too, and a frame wait
  // built on it would never end.
  await page.evaluate(async () => {
    for (let frame = 0; frame < 2; frame += 1) {
      const animation = new Animation(new KeyframeEffect(null, [], 1), document.timeline);
      animation.play();
      await animation.finished;
    }
  });
}
