import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';

const root = join(import.meta.dir, '..');
const svelteCheck = join(root, 'node_modules/.bin/svelte-check');

/**
 * A fixture consumer imports `@lostgradient/cinder` by name. Its declaration reexports a family component.
 * Both runtime entries lead to a string prop. Only following both declaration entries gives
 * the consumer a number prop, so the diagnostic proves which files svelte-check read.
 * The directory lives under the repository's ignored `tmp/` so `svelte` resolves from the root.
 */
await mkdir(join(root, 'tmp'), { recursive: true });
const workspace = await mkdtemp(join(root, 'tmp', 'svelte-declarations-'));
const library = join(workspace, 'node_modules/@lostgradient/cinder');
const family = join(workspace, 'node_modules/@lostgradient/button');
await Bun.write(
  join(family, 'package.json'),
  Bun.file(join(root, 'components/button/package.json')),
);
await Bun.write(
  join(family, 'src/components/button/index.ts'),
  "export { default } from './button.svelte';",
);
await Bun.write(
  join(library, 'package.json'),
  Bun.file(join(root, 'components/core/package.json')),
);
await Bun.write(
  join(family, 'src/components/button/button.svelte'),
  `<script lang="ts">\n  let { label }: { label: string } = $props();\n</script>\n\n<p>{label}</p>\n`,
);
await Bun.write(
  join(library, 'src/index.ts'),
  "export { default } from '@lostgradient/button/components/button/button.svelte';",
);
await Bun.write(
  join(library, '.types/src/index.d.ts'),
  "export { default } from '@lostgradient/button/components/button/index.ts';",
);
await Bun.write(
  join(family, '.types/src/components/button/index.d.ts'),
  "export { default } from './button.svelte';",
);
await Bun.write(
  join(family, '.types/src/components/button/button.svelte.d.ts'),
  `import type { Component } from 'svelte';\ndeclare const Widget: Component<{ label: number }>;\nexport default Widget;\n`,
);
await Bun.write(
  join(workspace, 'tsconfig.json'),
  JSON.stringify({
    extends: '@lostgradient/typescript/browser.json',
    include: ['*.svelte'],
  }),
);
await Bun.write(
  join(workspace, 'Consumer.svelte'),
  `<script lang="ts">\n  import Widget from '@lostgradient/cinder';\n</script>\n\n<Widget label="text" />\n`,
);

let result: Awaited<ReturnType<typeof runWithHangGuard>>;
try {
  result = await runWithHangGuard(
    [svelteCheck, '--output', 'machine', '--workspace', workspace, '--tsconfig', './tsconfig.json'],
    { cwd: workspace },
  );
} finally {
  await rm(workspace, { force: true, recursive: true });
}

test('svelte-check follows a component reexport through both declaration conditions', () => {
  const output = result.stdout.toString();
  // The declaration says `label` is a number, so the string the consumer passes is the error.
  // Were the `.svelte` source read, `label` would be a string and the check would pass.
  expect(output).toContain("Type 'string' is not assignable to type 'number'");
  expect(output).toMatch(/COMPLETED \d+ FILES 1 ERRORS/);
  expect(result.exitCode).toBe(1);
});
