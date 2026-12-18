import { AtRule, parse, type Container, type Document, type Rule } from 'postcss';

const NOT_PSEUDO = /:not\((?:[^()]|\([^()]*\))*\)/g;
const DISABLED_SELECTOR = /disabled/i;
const FADE_TOKEN = '--cinder-opacity-disabled';

function isFraction(value: string): boolean {
  const number = Number.parseFloat(value);
  return Number.isFinite(number) && number > 0 && number < 1;
}

function insideKeyframes(rule: Rule): boolean {
  let ancestor: Container | Document | undefined = rule.parent;
  while (ancestor !== undefined) {
    if (ancestor instanceof AtRule && /keyframes$/i.test(ancestor.name)) return true;
    ancestor = ancestor.parent;
  }
  return false;
}

/** Every disabled-state fade in a stylesheet, as `selector { declaration }`. */
export function disabledFades(source: string): string[] {
  const offenders: string[] = [];
  parse(source).walkRules((rule) => {
    if (insideKeyframes(rule)) return;
    const selector = rule.selector.replaceAll(NOT_PSEUDO, '');
    const disabled = DISABLED_SELECTOR.test(selector);
    rule.walkDecls((declaration) => {
      const fade =
        declaration.prop === 'opacity' &&
        disabled &&
        (isFraction(declaration.value) || declaration.value.includes(FADE_TOKEN));
      const token = declaration.prop !== FADE_TOKEN && declaration.value.includes(FADE_TOKEN);
      if (fade || token) {
        offenders.push(
          `${rule.selector.replaceAll(/\s+/g, ' ')} { ${declaration.prop}: ${declaration.value} }`,
        );
      }
    });
  });
  return offenders;
}
