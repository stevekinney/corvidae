import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Package-owned browser suites, including the pre-existing independent pilots. */
export function browserBatchPackages(root: string): string[] {
  const packages: string[] = [];
  for (const path of new Bun.Glob('{components,packages}/*/browser/harness.ts').scanSync({
    cwd: root,
  })) {
    const manifestPath = join(root, dirname(path), '..', 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name?: string;
      scripts?: Record<string, string>;
    };
    if (manifest.name && manifest.scripts?.['test:browser']) packages.push(manifest.name);
  }
  return packages.toSorted();
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..');
  const packages = browserBatchPackages(root);
  if (packages.length === 0) throw new Error('No package browser suites found.');
  const child = Bun.spawn(
    [
      'bunx',
      'turbo',
      'run',
      'test:browser',
      '--concurrency=1',
      // One package's failure doesn't hide the suites after it.
      '--continue',
      ...packages.map((name) => `--filter=${name}`),
    ],
    {
      cwd: root,
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );
  process.exit(await child.exited);
}
