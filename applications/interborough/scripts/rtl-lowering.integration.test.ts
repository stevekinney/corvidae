import { outcomeOf, rethrow } from '@lostgradient/testing';
import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loweredRtlSelectors } from '../../../components/foundation/src/styles/rtl-lowering.test-support.ts';

// Run the production bundle under the shared awake-time hang guard.
const outcome = await outcomeOf(async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'interborough-rtl-css-'));
  const previousNodeEnvironment = process.env['NODE_ENV'];
  try {
    process.env['NODE_ENV'] = 'production';
    const { buildApplication } = await import('./build.ts');
    const { directory, files } = await buildApplication({
      outdir: join(scratch, 'build'),
      // buildApplication ignores the private build receipt.
      buildPrivate: async ({ outputDirectory }) => ({
        directory: outputDirectory,
        manifest: {} as never,
      }),
    });
    const stylesheets = files.filter((file) => file.endsWith('.css'));
    expect(stylesheets.length).toBeGreaterThan(0);
    const offensesByFile = await Promise.all(
      stylesheets.map(async (file) => {
        const selectors = loweredRtlSelectors(await Bun.file(join(directory, file)).text());
        return selectors.map((selector) => `${file}: ${selector}`);
      }),
    );
    const offenders = offensesByFile.flat();
    expect(
      offenders,
      `Bun lowered these Cinder selectors to :lang(ae):\n${offenders.join('\n')}`,
    ).toEqual([]);
  } finally {
    if (previousNodeEnvironment === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = previousNodeEnvironment;
    await rm(scratch, { recursive: true, force: true });
  }
});

test('Interborough production CSS preserves Cinder direction without a language switch', () => {
  rethrow(outcome);
});
