import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';

import { CINDER_COMPONENT_SOURCE } from './component-sources.ts';
import { liveGeneratedFiles } from './manifest-cache.ts';
import { REPOSITORY_ROOT } from './playground-paths.ts';
import { handleStylesRoute, rewritePackageComponentStyleImports } from './static-assets.ts';

const CORE_STYLESHEET = join(CINDER_COMPONENT_SOURCE.packageRoot, 'src', 'styles', 'probe.css');

it('serves the published token candidate through the existing styles route', async () => {
  const path = join(REPOSITORY_ROOT, 'components/tokens/src/styles/tokens-base.css');
  liveGeneratedFiles.set(path, ':root { --cinder-probe: candidate; }');
  try {
    const response = await handleStylesRoute('tokens-base.css');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('--cinder-probe: candidate');
  } finally {
    liveGeneratedFiles.delete(path);
  }
});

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

  it('rewrites a foundation specifier to the URL of the stylesheet foundation owns', () => {
    const css = rewritePackageComponentStyleImports(
      "@import '@lostgradient/foundation/foundation.css' layer(cinder.foundation);\n@import '@lostgradient/foundation/components/_row-item.css';",
      CORE_STYLESHEET,
    );
    expect(css).toBe(
      "@import '/styles/foundation.css' layer(cinder.foundation);\n@import '/styles/components/_row-item.css';",
    );
  });

  it('leaves a specifier the stylesheet cannot resolve as written', () => {
    const css = "@import '@lostgradient/no-such-package/file.css';";
    expect(rewritePackageComponentStyleImports(css, CORE_STYLESHEET)).toBe(css);
  });
});
