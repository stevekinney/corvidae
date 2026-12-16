import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';

import { CINDER_COMPONENT_SOURCE } from './component-sources.ts';
import { rewritePackageComponentStyleImports } from './static-assets.ts';

const CORE_STYLESHEET = join(CINDER_COMPONENT_SOURCE.packageRoot, 'src', 'styles', 'probe.css');

describe('rewritePackageComponentStyleImports', () => {
  it('rewrites a tokens package specifier to the URL of the owning package file', () => {
    const css = rewritePackageComponentStyleImports(
      "@import '@lostgradient/tokens/tokens.css' layer(cinder.tokens);\n.rule {}",
      CORE_STYLESHEET,
    );
    expect(css).toBe("@import '/styles/tokens.css' layer(cinder.tokens);\n.rule {}");
  });

  it('rewrites a peer component specifier to its /components/ route in the same pass', () => {
    const css = rewritePackageComponentStyleImports(
      "@import '@lostgradient/cinder/button/styles';\n@import '@lostgradient/tokens/tokens.css';",
      CORE_STYLESHEET,
    );
    expect(css).toBe("@import '/components/button/button.css';\n@import '/styles/tokens.css';");
  });

  it('leaves a specifier the stylesheet cannot resolve as written', () => {
    const css = "@import '@lostgradient/no-such-package/file.css';";
    expect(rewritePackageComponentStyleImports(css, CORE_STYLESHEET)).toBe(css);
  });
});
