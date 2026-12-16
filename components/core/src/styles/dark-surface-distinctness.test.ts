/**
 * Loupe audit round two, 2026-12-16: states and surfaces that read the same in dark.
 *
 * Reviewers could not tell a dark soft Button, an active menu row, a pressed preset, a skeleton, a
 * pending step, a disabled stepper or a shared-border divider from the surface beside it. Each
 * fix is a declaration in a component stylesheet (the token changes are pinned in
 * `components/tokens/src/tokens/retuned-theme-values.test.ts`). The cascade cannot be evaluated
 * here, so these read each stylesheet and assert the declaration; every one fails with its fix
 * reverted.
 *
 * Catches: a component that hand-picks a near-surface fill where a distinct token exists.
 * Review on 2027-03-15: remove any pin whose component has since moved to a shared token.
 */
import { describe, expect, test } from 'bun:test';

async function css(path: string): Promise<string> {
  return Bun.file(new URL(path, import.meta.url)).text();
}

/** The body of the first rule whose selector text contains `selector`. */
function rule(source: string, selector: string): string {
  const start = source.indexOf(selector);
  expect(start, `${selector} is in the stylesheet`).toBeGreaterThan(-1);
  const open = source.indexOf('{', start);
  const close = source.indexOf('}', open);
  return source.slice(open + 1, close);
}

describe('filled controls draw the page-coloured gap before the focus ring', () => {
  test('a focused FloatingAction uses the filled gap, not the zero ring offset', async () => {
    const source = await css('../components/floating-action/floating-action.css');
    const focus = rule(source, '.cinder-floating-action:focus-visible {');
    expect(focus).toContain('var(--_cinder-focus-ring-filled-gap) var(--cinder-ring-offset-color)');
    expect(focus).not.toContain('var(--cinder-ring-offset)');
  });
});

describe('dark tints are strong enough to part from a dark page', () => {
  test('the FeaturedIcon soft tint is 20% of the tone, not 12%', async () => {
    const source = await css('../components/featured-icon/featured-icon.css');
    expect(source).not.toContain('solid) 12%');
    expect(source.match(/solid\) 20%/g)?.length).toBe(5);
  });

  test('a selected ActionRow takes the shared soft accent pair, resting and hovered', async () => {
    const source = await css('../components/action-row/action-row.css');
    const selected = rule(source, '.cinder-action-row[data-cinder-selected] {');
    expect(selected).toContain('background: var(--cinder-accent-soft-background)');
    expect(selected).toContain('color: var(--cinder-accent-soft-text)');
    expect(source).toContain('background: var(--cinder-accent-soft-background-hover)');
  });

  test('the pressed DateRangeField preset takes the shared soft accent pair', async () => {
    const source = await css('../components/date-range-field/date-range-field.css');
    const pressed = rule(source, ".cinder-date-range-field__preset-btn[aria-pressed='true'] {");
    expect(pressed).toContain('background: var(--cinder-accent-soft-background)');
    expect(pressed).toContain('color: var(--cinder-accent-soft-text)');
  });

  test('the unread badge of a conversation list takes the shared soft accent pair', async () => {
    const source = await css(
      '../../../chat/src/lib/components/chat-conversation-list/chat-conversation-list.css',
    );
    const badge = rule(source, '.cinder-chat-conversation-list__badge {');
    expect(badge).toContain('background: var(--cinder-accent-soft-background)');
    expect(badge).toContain('color: var(--cinder-accent-soft-text)');
  });

  test('the soft Button takes the shared soft accent pair at rest, hover and press', async () => {
    const source = await css('../components/button/button.css');
    expect(rule(source, '.cinder-button.button-variant-soft {')).toContain(
      'background: var(--cinder-accent-soft-background);',
    );
    expect(source).toContain('background: var(--cinder-accent-soft-background-hover);');
    expect(source).toContain('background: var(--cinder-accent-soft-background-active);');
    expect(rule(source, '.cinder-button.button-variant-soft {')).toContain(
      'color: var(--cinder-accent-soft-text);',
    );
  });
});

describe('a row, a track and a divider read against the surface they sit on', () => {
  test('the active MegaMenu row uses the selected tint, not the hover wash', async () => {
    const source = await css('../components/mega-menu/mega-menu.css');
    const active = rule(source, ".cinder-mega-menu__submenu-trigger[data-active='true'] {");
    expect(active).toContain('background: var(--cinder-selected-background)');
  });

  test('the Feed loading skeleton uses the skeleton token, not the inset surface', async () => {
    const source = await css('../components/feed/feed.css');
    const skeleton = rule(source, '.cinder-feed-log__skeleton {');
    expect(skeleton).toContain('background: var(--cinder-skeleton-background)');
    expect(skeleton).not.toContain('--cinder-surface-inset');
  });

  test('the shared-borders StatisticGroup divider is the border tier, not the muted one', async () => {
    const source = await css('../components/statistic-group/statistic-group.css');
    const root = rule(source, ".cinder-statistic-group[data-cinder-variant='shared-borders'] {");
    expect(root).toContain('background: var(--cinder-border);');
    expect(root).not.toContain('--cinder-border-muted');
  });

  test('an Avatar edge is the border tier, so initials on a card keep their circle', async () => {
    const source = await css('../components/avatar/avatar.css');
    const avatar = rule(source, '.cinder-avatar {');
    expect(avatar).toContain('solid var(--cinder-border);');
  });

  test('a system Message takes the strong tier for its dashed edge', async () => {
    const source = await css('../components/message/message.css');
    const system = rule(source, ".cinder-message[data-cinder-role='system'] {");
    expect(system).toContain('border-color: var(--cinder-border-strong)');
    expect(system).toContain('border-style: dashed');
  });

  test('Surface tones carry their lift in the edge: strong for raised, muted for inset', async () => {
    const source = await css('../components/surface/surface.css');
    expect(rule(source, "[data-cinder-tone='raised'] {")).toContain(
      'border-color: var(--cinder-border-strong)',
    );
    expect(rule(source, "[data-cinder-tone='inset'] {")).toContain(
      'border-color: var(--cinder-border-muted)',
    );
  });

  test('a Meter legend swatch is 12px with an edge, so the free tone parts from the page', async () => {
    const source = await css('../components/meter/meter.css');
    const swatch = rule(source, '.cinder-meter__swatch {');
    expect(swatch).toContain('inline-size: 0.75rem');
    expect(swatch).toContain('box-shadow: inset 0 0 0 var(--cinder-border-width)');
  });
});

describe('a disabled control no longer matches an enabled one', () => {
  test('a NumberInput stepper at its limit takes the shared disabled fill', async () => {
    const source = await css('../components/number-input/number-input.css');
    const disabled = rule(source, '.cinder-number-input__stepper:disabled {');
    expect(disabled).toContain('background: var(--cinder-control-background-disabled)');
  });

  test('a disabled Slider range is the dimmed accent, never the heavier disabled-text grey', async () => {
    const source = await css('../components/slider/slider.css');
    const range = rule(source, '.cinder-slider[data-cinder-disabled] .cinder-slider__range {');
    expect(range).toContain('var(--cinder-accent-solid) 55%, transparent');
    expect(range).not.toContain('--cinder-text-disabled');
  });
});
