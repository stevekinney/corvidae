import { expect } from 'bun:test';
import { parse } from 'postcss';

export function expectSharedGroupLabelTypography(css: string, className: string): void {
  const selector = new RegExp(`\\.${className}(?![\\w-])`);
  const overrides: string[] = [];
  parse(css).walkRules((rule) => {
    if (!selector.test(rule.selector)) return;
    rule.walkDecls(/^(?:color|font|font-size|font-weight)$/i, ({ prop }) => {
      overrides.push(`${rule.selector}: ${prop}`);
    });
  });
  expect(overrides).toEqual([]);
}
