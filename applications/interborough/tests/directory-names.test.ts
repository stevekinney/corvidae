import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../..');
const interborough = join(root, 'applications/interborough');

async function files(directory: string, pattern: string): Promise<string[]> {
  const found: string[] = [];
  for await (const path of new Bun.Glob(pattern).scan({ cwd: directory, absolute: true })) {
    if (!path.includes('/node_modules/')) found.push(path);
  }
  return found.toSorted();
}

async function readLines(path: string): Promise<string[]> {
  const text = await Bun.file(path).text();
  return text.split('\n');
}

describe('the renamed application directory', () => {
  test('no source, script, guard or document still names the old `app` directory', async () => {
    // The archived comparison bytes are pinned by the fixtures and their test; they keep the old name.
    const pinned = new Set([
      join(root, 'scripts/chef/landing-comparison.test.ts'),
      import.meta.path,
    ]);
    const candidates = [
      ...(await files(interborough, '{src,scripts,tests}/**/*.{ts,svelte}')),
      ...(await files(root, 'scripts/chef/*.ts')),
      ...(await files(root, 'documentation/repository/*.md')),
    ].filter((path) => !pinned.has(path));
    const oldName =
      /src\/app\/|src\/\{app[,}]|(?<![\w./-])app\/(?:copy|views|shell|restart|records)\b/;
    const offenders: string[] = [];
    for (const path of candidates) {
      const lines = await readLines(path);
      lines.forEach((line, index) => {
        if (oldName.test(line)) offenders.push(`${path.slice(root.length + 1)}:${index + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe('cross-area imports in the host', () => {
  test('a host source file reaches another area by the alias, not a relative path', async () => {
    const crossArea = /from '\.\.\/(?:application|lib|routes|private-routes|views|styles)\//;
    const offenders: string[] = [];
    for (const path of await files(interborough, 'src/host/**/*.ts')) {
      if (/\.test(?:-support)?\.ts$/.test(path)) continue;
      const lines = await readLines(path);
      lines.forEach((line, index) => {
        if (crossArea.test(line)) offenders.push(`${path.slice(root.length + 1)}:${index + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
