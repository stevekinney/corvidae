import { parse } from 'postcss';
import selectorParser from 'postcss-selector-parser';

/** Find Cinder selectors that Bun made dependent on its RTL language list. */
export function loweredRtlSelectors(css: string): string[] {
  const offenders = new Set<string>();
  parse(css).walkRules((rule) => {
    for (const selector of selectorParser().astSync(rule.selector).nodes) {
      let cinderClass = false;
      let languageSwitch = false;
      selector.walkClasses((node) => {
        if (node.value.startsWith('cinder-')) cinderClass = true;
      });
      selector.walkPseudos((node) => {
        if (node.value === ':lang' && node.toString() === ':lang(ae)') languageSwitch = true;
      });
      if (cinderClass && languageSwitch) offenders.add(selector.toString().trim());
    }
  });
  return [...offenders].toSorted();
}
