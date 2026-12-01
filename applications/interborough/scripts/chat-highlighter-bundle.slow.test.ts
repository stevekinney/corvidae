/**
 * The standalone half of Chat's highlighter proof. `build.slow.test.ts` proves the Interborough
 * bundle carries only the grammars it configures; this file proves a consumer that configures
 * nothing still gets every Shiki grammar, so arbitrary-language highlighting keeps its default.
 */
import { outcomeOf, rethrow } from '@lostgradient/testing';
import { buildProduction } from '@lostgradient/velveteen/build';
import { afterAll, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { PACKAGE_DIRECTORY } from './build.ts';
import { wasmPlugin } from './browser-build.ts';

const scratchRoot = join(PACKAGE_DIRECTORY, '.cache');
await mkdir(scratchRoot, { recursive: true });
const scratch = await mkdtemp(join(scratchRoot, 'standalone-chat-'));
afterAll(() => rm(scratch, { recursive: true, force: true }));

/** A language the Interborough highlighter does not configure and Shiki ships. */
const OUTSIDE_THE_APPLICATION_REGISTRY = 'haskell';
const GRAMMAR_MODULE = /@shikijs\/langs\/dist\/([^/]+)\.mjs$/;

let builtMetafile: Bun.BuildMetafile | undefined;
const buildOutcome = await outcomeOf(async () => {
  const routesDirectory = join(scratch, 'routes');
  await mkdir(routesDirectory, { recursive: true });
  await Bun.write(
    join(routesDirectory, '+page.svelte'),
    `<script lang="ts">
  import { Chat, createConversationHistory } from '@lostgradient/chat';
  const conversation = createConversationHistory({ id: 'standalone' });
</script>
<Chat id="standalone" {conversation} />
`,
  );
  await Bun.write(join(routesDirectory, '+layout.server.ts'), 'export const ssr = false;\n');
  let metafile: Bun.BuildMetafile | undefined;
  await buildProduction({
    projectDirectory: PACKAGE_DIRECTORY,
    routesDirectory,
    outputDirectory: join(scratch, 'generation'),
    browserConditions: ['unwasm'],
    browserPlugins: [wasmPlugin],
    onBuildMetadata: ({ browser }) => {
      metafile = browser;
    },
  });
  builtMetafile = metafile;
});

it('bundles every Shiki grammar for a Chat that configures no highlighter', () => {
  rethrow(buildOutcome);
  const metafile = builtMetafile;
  if (metafile === undefined) throw new Error('the standalone build reported no metafile');
  const grammars = new Set<string>();
  for (const output of Object.values(metafile.outputs)) {
    for (const input of Object.keys(output.inputs)) {
      const name = GRAMMAR_MODULE.exec(input)?.[1];
      if (name !== undefined) grammars.add(name);
    }
  }
  expect(grammars.has(OUTSIDE_THE_APPLICATION_REGISTRY)).toBe(true);
  expect(grammars.size).toBeGreaterThan(100);
});
