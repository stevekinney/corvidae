/**
 * Round two of the design audit, pinned against the stylesheet (happy-dom computes no layout):
 * a group's rows keep 44px Deny and Approve in a narrow card, a long command wraps inside the card,
 * the file list never scrolls sideways, and the disclosures answer a pointer.
 */
import { describe, expect, test } from 'bun:test';
import { parse, type AtRule, type Rule } from 'postcss';

const css = await Bun.file(new URL('./approval-card.css', import.meta.url)).text();

function declarationsFor(selectorPattern: RegExp, within?: RegExp): Map<string, string> {
  const found = new Map<string, string>();
  parse(css).walkRules((rule: Rule) => {
    if (!selectorPattern.test(rule.selector.replaceAll(/\s+/g, ' '))) return;
    const parent = rule.parent;
    if (
      within !== undefined &&
      !(parent?.type === 'atrule' && within.test((parent as AtRule).params))
    ) {
      return;
    }
    rule.walkDecls((declaration) => {
      found.set(declaration.prop, declaration.value);
    });
  });
  return found;
}

describe('ApprovalCard round two', () => {
  test('row layout buttons keep their painted height in a card narrower than 32rem, so Deny, Approve and Add note share a height', () => {
    const rule = declarationsFor(
      /^\.cinder-approval-card__row-actions \.cinder-button:is\(/,
      /inline-size < 32rem/,
    );
    // The 44px target is the Button's hit-area pseudo-element, not a taller face.
    expect(rule.has('min-block-size')).toBe(false);
    expect(rule.get('min-inline-size')).toBe('var(--cinder-touch-target-min)');
  });

  test('a command and its code block wrap inside the card instead of widening it', () => {
    const rule = declarationsFor(
      /^\.cinder-approval-card__command, \.cinder-approval-card__command \.cinder-code-block$/,
    );
    expect(rule.get('min-inline-size')).toBe('0');
    expect(rule.get('overflow-wrap')).toBe('anywhere');
    expect(rule.get('max-inline-size')).toContain('100%');
  });

  test('the file list scrolls down only', () => {
    const rule = declarationsFor(/^\.cinder-approval-card__file-list$/);
    expect(rule.get('overflow-x')).toBe('clip');
    expect(rule.get('min-inline-size')).toBe('0');
  });

  test('the Input and source-said disclosures have a hover and a pressed state', () => {
    expect(css).toMatch(
      /@media \(hover: hover\) \{\s*\.cinder-approval-card__input-toggle:hover,\s*\.cinder-approval-card__said-toggle:hover/,
    );
    const pressed = declarationsFor(
      /^\.cinder-approval-card__input-toggle:active, \.cinder-approval-card__said-toggle:active$/,
    );
    expect(pressed.get('background')).toBe('var(--cinder-surface-pressed)');
  });
});

describe('ApprovalCard round four', () => {
  test('two borderless details in a stack are parted by a hairline and a gap', () => {
    const rule = declarationsFor(
      /^\.cinder-approval-card--detail \+ \.cinder-approval-card--detail$/,
    );
    expect(rule.get('border-block-start')).toContain('var(--cinder-border-width)');
    expect(rule.get('padding-block-start')).toBe('var(--cinder-space-6)');
    expect(rule.get('margin-block-start')).toBe('var(--cinder-space-6)');
  });
});
