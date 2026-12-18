import { Glob } from 'bun';
import { join } from 'node:path';
import { list, parse } from 'postcss';
import selectorParser from 'postcss-selector-parser';
import { cinderSourceRoots } from './lib/component-families.ts';

const properties = /^(?:inset-inline-(?:start|end)|border-(?:start|end)-(?:start|end)-radius)$/i;

/** Find declarations and selectors that Bun's CSS targets lower using language. */
export function rtlUnsafeCss(css: string): string[] {
  const violations: string[] = [];
  const stylesheet = parse(css);
  stylesheet.walkDecls((declaration) => {
    const property = declaration.prop.toLowerCase();
    const asymmetric =
      property === 'inset-inline' &&
      new Set(list.space(declaration.value.replace(/\/\*[\s\S]*?\*\//g, ' '))).size > 1;
    if (properties.test(property) || asymmetric) {
      violations.push(`${declaration.source?.start?.line}: ${declaration.toString()}`);
    }
  });
  stylesheet.walkRules((rule) => {
    selectorParser()
      .astSync(rule.selector)
      .walkPseudos((pseudo) => {
        if (pseudo.value.toLowerCase() === ':dir' && pseudo.nodes?.length) {
          violations.push(`${rule.source?.start?.line}: ${rule.selector}`);
        }
      });
  });
  return violations;
}

if (import.meta.main) {
  const violations: string[] = [];
  // Cinder's stylesheets, the foundation workspace's (COR-2084) and each family's, all reported
  // as `src/...`.
  for (const workspace of cinderSourceRoots()) {
    const source = join(workspace, 'src');
    for await (const path of new Glob('**/*.css').scan({ cwd: source })) {
      const css = await Bun.file(join(source, path)).text();
      violations.push(...rtlUnsafeCss(css).map((violation) => `src/${path}:${violation}`));
    }
  }
  if (violations.length > 0) {
    console.error(violations.toSorted().join('\n'));
    console.error(
      'Use symmetric insets with direction-aware alignment, logical margins or padding, ' +
        "or physical values selected by [dir='rtl'] with a reset for nested [dir='ltr'].",
    );
    process.exitCode = 1;
  }
}
