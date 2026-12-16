import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cinderSource } from './cinder-source.test-support.ts';
import { loweredRtlSelectors } from './rtl-lowering.test-support.ts';

test('the selector check distinguishes nested language switches from other selectors', () => {
  const offending = '.cinder-field:where(:lang(ae), :lang(ar))::after';
  expect(
    loweredRtlSelectors(
      `@layer components {
        ${offending}, .other:lang(ae), .cinder-label:lang(ar) { color: red; }
        :where([dir='rtl']) .cinder-field { right: 0; }
      }`,
    ),
  ).toEqual([offending]);
});

test('Bun preserves direction without a language switch in the full Cinder stylesheet', async () => {
  const outdir = await mkdtemp(join(tmpdir(), 'cinder-rtl-css-'));
  try {
    const build = await Bun.build({
      entrypoints: [cinderSource('styles/all.css')],
      outdir,
    });
    expect(build.success).toBe(true);
    const output = build.outputs.find((artifact) => artifact.path.endsWith('.css'));
    if (!output) throw new Error('Building all.css produced no stylesheet');
    const offenders = loweredRtlSelectors(await output.text());
    expect(
      offenders,
      `Bun lowered these Cinder selectors to :lang(ae):\n${offenders.join('\n')}`,
    ).toEqual([]);
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }
});
