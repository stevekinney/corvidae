import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeStaleProcessOutput } from './stale-process-output.ts';

/** Larger than any process ID macOS or Linux assigns, so no process can hold it. */
const DEAD_PROCESS = '2147483647';

describe('removeStaleProcessOutput', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'playground-stale-output-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('removes the output of stopped servers and keeps everything else', async () => {
    const running = String(process.pid);
    for (const output of ['velveteen', 'live-examples']) {
      for (const name of [DEAD_PROCESS, running, 'shared']) {
        await mkdir(join(root, output, name, 'server'), { recursive: true });
        await writeFile(join(root, output, name, 'server', 'build.js'), '');
      }
    }
    await mkdir(join(root, 'other', DEAD_PROCESS), { recursive: true });

    await removeStaleProcessOutput(root);

    for (const output of ['velveteen', 'live-examples']) {
      const remaining = await readdir(join(root, output));
      expect(new Set(remaining)).toEqual(new Set([running, 'shared']));
    }
    expect(await readdir(join(root, 'other'))).toEqual([DEAD_PROCESS]);
  });

  it('does nothing before the first build', async () => {
    await removeStaleProcessOutput(join(root, 'missing'));

    expect(await readdir(root)).toEqual([]);
  });
});
