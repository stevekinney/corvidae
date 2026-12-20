import { expect, test } from '@playwright/test';
import { tokenFixtureRoute } from '../../../../testing/testing/src/playwright/token-fixture-route.ts';

test('surface, text, and border tokens resolve from a nested host container', async ({ page }) => {
  await page.goto(tokenFixtureRoute);

  const resolved = await page.evaluate(() => {
    const host = document.createElement('section');
    host.style.setProperty('--cinder-surface', 'rgb(11, 22, 33)');
    host.style.setProperty('--cinder-text-default', 'rgb(244, 233, 222)');
    host.style.setProperty('--cinder-border', 'rgb(77, 88, 99)');

    const child = document.createElement('div');
    child.style.backgroundColor = 'var(--cinder-surface)';
    child.style.color = 'var(--cinder-text-default)';
    child.style.border = '1px solid var(--cinder-border)';
    host.append(child);
    document.body.append(host);

    const style = getComputedStyle(child);
    return {
      backgroundColor: style.backgroundColor,
      color: style.color,
      borderColor: style.borderColor,
    };
  });

  expect(resolved).toEqual({
    backgroundColor: 'rgb(11, 22, 33)',
    color: 'rgb(244, 233, 222)',
    borderColor: 'rgb(77, 88, 99)',
  });
});

/**
 * CIN-245: what a scoped `--cinder-border-ink` override does, and does not, do.
 *
 * The three structural border tiers are `color-mix()` values over one ink, and
 * the obvious reading of that is "set the ink anywhere and the borders follow."
 * They do not. `var()` inside a custom property is substituted where that
 * property is DECLARED, so `--cinder-border` computes against `:root`'s ink and
 * every descendant inherits the already-resolved value — setting only the ink
 * further down changes nothing.
 *
 * That is how every derived token in the corpus behaves, not a border-specific
 * quirk, but the ink invites the wrong assumption. Pinned here in both
 * directions so the documented workaround (redeclare the tiers in the same
 * scope) cannot silently stop being the right advice.
 */
test('a scoped border-ink override retints only where the tiers are redeclared', async ({
  page,
}) => {
  await page.goto(tokenFixtureRoute);

  const resolved = await page.evaluate(() => {
    const BRAND = 'oklch(0.5 0.3 30)';
    const borderProperty = 'borderColor';
    const read = (host: HTMLElement) => {
      const child = document.createElement('div');
      child.style[borderProperty] = 'var(--cinder-border)';
      host.append(child);
      const value = getComputedStyle(child).borderColor;
      host.remove();
      return value;
    };

    const inkOnly = document.createElement('section');
    inkOnly.style.setProperty('--cinder-border-ink', BRAND);
    document.body.append(inkOnly);

    const inkAndTier = document.createElement('section');
    inkAndTier.style.setProperty('--cinder-border-ink', BRAND);
    inkAndTier.style.setProperty(
      '--cinder-border',
      'color-mix(in oklch, var(--cinder-border-ink), transparent 52%)',
    );
    document.body.append(inkAndTier);

    const untouched = document.createElement('section');
    document.body.append(untouched);

    return {
      inkOnly: read(inkOnly),
      inkAndTier: read(inkAndTier),
      untouched: read(untouched),
    };
  });

  // The ink alone does not reach the already-resolved tier.
  expect(resolved.inkOnly).toBe(resolved.untouched);
  // Redeclaring the tier in the same scope does.
  expect(resolved.inkAndTier).not.toBe(resolved.untouched);
  // Pinned exactly rather than by substring. Chromium keeps a
  // `color-mix(in oklch, ...)` result in oklch rather than collapsing it to
  // `rgb()`, so both halves of the claim are legible in one string: the
  // `0.5 0.3 30` proves the scoped ink was the one consulted, and the `/ 0.48`
  // proves the tier's own alpha survived the substitution. A substring match on
  // either half alone would pass on a value that got the other half wrong.
  expect(resolved.inkAndTier).toBe('oklch(0.5 0.3 30 / 0.48)');
});

/**
 * Inside a `[data-theme]` scope the derivation chain is live: every derived
 * token is redeclared in each theme block (the generator materializes those
 * entries from the base recipe), so overriding a base token on the scoped
 * element re-derives its dependents right there instead of inheriting the
 * values `:root` already computed.
 */
test('a base override inside a [data-theme] scope re-derives its dependents', async ({ page }) => {
  await page.goto(tokenFixtureRoute);

  const resolved = await page.evaluate(() => {
    const read = (host: HTMLElement, property: string) => {
      const child = document.createElement('div');
      child.style.color = `var(${property})`;
      host.append(child);
      return getComputedStyle(child).color;
    };
    const theme = (overrides: Record<string, string>) => {
      const host = document.createElement('div');
      host.dataset['theme'] = 'light';
      for (const [property, value] of Object.entries(overrides)) {
        host.style.setProperty(property, value);
      }
      document.body.append(host);
      return host;
    };

    const plain = theme({});
    const accent = theme({ '--cinder-accent-solid': 'oklch(0.6 0.2 30)' });
    const ink = theme({ '--cinder-border-ink': 'oklch(0.5 0.2 30)' });
    return {
      plainHover: read(plain, '--cinder-accent-solid-hover'),
      accentHover: read(accent, '--cinder-accent-solid-hover'),
      plainBorder: read(plain, '--cinder-border'),
      inkBorder: read(ink, '--cinder-border'),
      inkControl: read(ink, '--cinder-border-control'),
    };
  });

  expect(resolved.accentHover).not.toBe(resolved.plainHover);
  // calc(l - 0.08) over the override, hue and chroma unchanged.
  expect(resolved.accentHover).toBe('oklch(0.52 0.2 30)');
  expect(resolved.inkBorder).not.toBe(resolved.plainBorder);
  // The light control edge is the ink at 50% (3:1 on every panel and the canvas; COR-2489).
  expect(resolved.inkControl).toBe('oklch(0.5 0.2 30 / 0.5)');
});

/**
 * An alias is substituted where it is declared, so one declared only at `:root` freezes to the
 * root's theme. The generator redeclares every alias whose target a theme block declares, so a
 * light island on a dark page gets the light control frame, not the page's dark one.
 */
test('aliases re-resolve inside a [data-theme] island on a differently themed page', async ({
  page,
}) => {
  await page.goto(tokenFixtureRoute);

  const resolved = await page.evaluate(() => {
    const root = document.documentElement;
    const previous = root.dataset['theme'];
    root.dataset['theme'] = 'dark';
    const read = (host: HTMLElement, property: string) => {
      const probe = document.createElement('div');
      probe.style.color = `var(${property})`;
      host.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const island = document.createElement('div');
    island.dataset['theme'] = 'light';
    document.body.append(island);
    const result = {
      islandFrame: read(island, '--cinder-control-background'),
      islandSurface: read(island, '--cinder-surface-raised'),
      islandEdge: read(island, '--cinder-control-border'),
      islandControlTier: read(island, '--cinder-border-control'),
      pageFrame: read(document.body, '--cinder-control-background'),
    };
    island.remove();
    if (previous === undefined) delete root.dataset['theme'];
    else root.dataset['theme'] = previous;
    return result;
  });

  expect(resolved.islandFrame).toBe(resolved.islandSurface);
  expect(resolved.islandEdge).toBe(resolved.islandControlTier);
  expect(resolved.islandFrame).not.toBe(resolved.pageFrame);
});
