/**
 * Reads a component stylesheet and returns the declarations of every rule whose selector matches
 * exactly. happy-dom does not compute styles from stylesheets, so a purely visual rule is pinned by
 * asserting the declaration in the CSS source.
 */
import { readFileSync } from 'node:fs';
import { parse, type AtRule, type Container, type Document, type Rule } from 'postcss';

/** Whether a rule sits inside a conditional at-rule (`@container`, `@media`, `@supports`). */
function isConditional(rule: Rule): boolean {
  for (let parent: Container | Document | undefined = rule.parent; parent; parent = parent.parent) {
    if (
      parent.type === 'atrule' &&
      ['container', 'media', 'supports'].includes((parent as AtRule).name)
    ) {
      return true;
    }
  }
  return false;
}

function matches(rule: Rule, selector: string): boolean {
  // A formatter may wrap a long selector, so compare with runs of whitespace collapsed.
  const collapse = (text: string): string =>
    text.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
  return rule.selectors.map(collapse).includes(collapse(selector));
}

/**
 * The declarations of every unconditional rule with exactly this selector, merged in source order.
 * A rule inside `@container`, `@media` or `@supports` is not included: those apply only under a
 * condition, so they do not describe the element's default.
 */
export function declarationsFor(stylesheetUrl: URL, selector: string): Map<string, string> {
  const declarations = new Map<string, string>();
  parse(readFileSync(stylesheetUrl, 'utf8')).walkRules((rule) => {
    if (isConditional(rule) || !matches(rule, selector)) return;
    rule.walkDecls((declaration) => {
      declarations.set(declaration.prop, declaration.value);
    });
  });
  return declarations;
}

/** Whether the stylesheet has an unconditional rule with exactly this selector. */
export function hasRule(stylesheetUrl: URL, selector: string): boolean {
  let found = false;
  parse(readFileSync(stylesheetUrl, 'utf8')).walkRules((rule) => {
    if (!isConditional(rule) && matches(rule, selector)) found = true;
  });
  return found;
}
