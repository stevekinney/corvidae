/**
 * Reads a component stylesheet and returns the declarations of every rule whose selector matches
 * exactly. happy-dom does not compute styles from stylesheets, so a purely visual rule is pinned by
 * asserting the declaration in the CSS source.
 */
import { readFileSync } from 'node:fs';
import { parse } from 'postcss';

/** The declarations of every rule with exactly this selector, merged in source order. */
export function declarationsFor(stylesheetUrl: URL, selector: string): Map<string, string> {
  const declarations = new Map<string, string>();
  parse(readFileSync(stylesheetUrl, 'utf8')).walkRules((rule) => {
    if (rule.selectors.map((candidate) => candidate.trim()).includes(selector)) {
      rule.walkDecls((declaration) => {
        declarations.set(declaration.prop, declaration.value);
      });
    }
  });
  return declarations;
}

/** Whether the stylesheet has a rule with exactly this selector. */
export function hasRule(stylesheetUrl: URL, selector: string): boolean {
  let found = false;
  parse(readFileSync(stylesheetUrl, 'utf8')).walkRules((rule) => {
    if (rule.selectors.map((candidate) => candidate.trim()).includes(selector)) found = true;
  });
  return found;
}
