import { parse } from 'postcss';
import selectorParser from 'postcss-selector-parser';

import { cinderFamilyDirectories } from '../packages/component-tooling/scripts/lib/component-families.ts';
import { runCountGuard, shorten } from './owner-rule-guard-support';

export const SCANNED_DIRECTORIES = [
  'components/core/src',
  // Each Cinder family workspace, which holds components that were core's.
  ...cinderFamilyDirectories().map((directory) => `${directory}/src`),
  'components/foundation/src',
];
const ALLOWLIST_PATH = 'scripts/group-label-fill-allowlist.json';
const LABEL_SUFFIX =
  /(?:group__(?:header|label|heading)|group-(?:header|label|heading)|__section-title)$/;
const STICKY_SURFACE = /^var\(\s*--cinder-surface(?:-canvas|-raised)?\s*\)$/;

function targetsGroupLabel(selector: selectorParser.Selector): boolean {
  const subject = selector.nodes.slice(
    selector.nodes.findLastIndex((node) => node.type === 'combinator') + 1,
  );
  return subject.some((node) => {
    if (node.type === 'class') {
      if (/^cinder-side-navigation-group__(?:label|heading)$/.test(node.value)) return false;
      return (
        node.value === 'cinder-group-label' ||
        node.value === 'cinder-group-label--ruled' ||
        node.value === 'cinder-grouped-list__header' ||
        LABEL_SUFFIX.test(node.value)
      );
    }
    return (
      node.type === 'pseudo' &&
      (node.value === ':is' || node.value === ':where') &&
      node.nodes.length > 0 &&
      node.nodes.every(targetsGroupLabel)
    );
  });
}

/** Each rule giving group labels a fill, with its line and offending declarations. */
export function findGroupLabelFills(source: string): string[] {
  const sites: string[] = [];
  parse(source).walkRules((rule) => {
    const declarations = rule.nodes.filter((node) => node.type === 'decl');
    const backgrounds = declarations.filter((node) =>
      /^(background|background-color)$/i.test(node.prop),
    );
    if (backgrounds.length === 0) return;

    const position = declarations.filter((node) => node.prop.toLowerCase() === 'position');
    const effectivePosition = position.findLast((node) => node.important) ?? position.at(-1);
    const sticky = effectivePosition?.value.toLowerCase() === 'sticky';
    const fills = backgrounds.filter(({ value }) => {
      return !/^(transparent|none)$/i.test(value) && !(sticky && STICKY_SURFACE.test(value));
    });
    if (fills.length === 0) return;
    if (!selectorParser().astSync(rule.selector).nodes.every(targetsGroupLabel)) return;

    const descriptions = fills.map(({ prop, value }) => `${prop}: ${value}`);
    sites.push(
      `${rule.source?.start?.line ?? 1} - ${shorten(rule.selector)} { ${descriptions.join('; ')} }`,
    );
  });
  return sites;
}

if (import.meta.main) {
  runCountGuard({
    name: 'check-group-label-fill',
    advice:
      'Use a transparent group label or, for a sticky label, the scroll container’s plain surface.',
    passed: 'group labels carry no fill beyond the allowlist',
    directories: SCANNED_DIRECTORIES,
    extensions: new Set(['.css']),
    allowlistPath: ALLOWLIST_PATH,
    find: findGroupLabelFills,
  }).catch((error: unknown) => {
    console.error('check-group-label-fill failed:', error);
    process.exitCode = 1;
  });
}
