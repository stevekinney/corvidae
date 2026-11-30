import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findBannedUsages, findHotPathViolations } from './check-hot-path-tests.ts';

let root: string;

async function write(relativePath: string, contents: string): Promise<void> {
  const absolutePath = join(root, relativePath);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, contents);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hot-path-fixture-'));

  await write(
    'src/banned-forms.test.ts',
    `
      import { readdirSync, globSync } from 'node:fs';
      import { readdir } from 'node:fs/promises';
      import fastGlob from 'fast-glob';
      import { glob } from 'glob';
      const first = new Bun.Glob('**/*.css');
      const second = new Bun.Glob('**/*.ts');
      for await (const file of second.scan({ cwd: '.' })) void file;
      void [readdirSync, globSync, readdir, fastGlob, glob, first];
    `,
  );

  await write(
    'src/with-helper.test.ts',
    `import { listFiles } from './helpers/list-files.ts';\nvoid listFiles;\n`,
  );
  await write(
    'src/helpers/list-files.ts',
    `import { readdirSync } from 'node:fs';\nexport const listFiles = () => readdirSync('.');\n`,
  );

  await write(
    'src/lane.slow.test.ts',
    `
      import { readdirSync } from 'node:fs';
      const glob = new Bun.Glob('**/*');
      void glob.scan({ cwd: '.' });
      void readdirSync;
    `,
  );
  await write(
    'src/integration-lane.integration.test.ts',
    `import { readdirSync } from 'node:fs';\nvoid readdirSync;\n`,
  );
  await write(
    'src/comment-and-string.test.ts',
    `
      // readdirSync and Bun.Glob are mentioned here only in a comment.
      /* readdir( globSync( new Bun.Glob('x').scan( */
      const label = 'readdir readdirSync globSync Bun.Glob fast-glob';
      const template = \`Bun.Glob \${label}\`;
      void template;
    `,
  );
  await write(
    'scripts/outside-helper.test.ts',
    `import { escape } from '../../outside/escape.ts';\nvoid escape;\n`,
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('findBannedUsages', () => {
  test.each([
    ['Bun.Glob', `const glob = new Bun.Glob('**/*');`],
    ['readdirSync', `readdirSync('.');`],
    ['readdir', `await readdir('.');`],
    ['globSync', `globSync('**/*');`],
    ['fast-glob', `import fg from 'fast-glob';`],
    ['glob', `import { glob } from 'glob';`],
    ['.scan(', `const files = new Bun.Glob('*').scan({ cwd: '.' });`],
  ])('flags %s', (name, source) => {
    expect(findBannedUsages(source, 'fixture.ts').map((usage) => usage.name)).toContain(name);
  });

  test('reports the line of the offending syntax', () => {
    const usages = findBannedUsages(`const a = 1;\n\nreaddirSync('.');\n`, 'fixture.ts');
    expect(usages).toEqual([{ name: 'readdirSync', line: 3 }]);
  });

  test('ignores names in comments and strings', () => {
    expect(
      findBannedUsages(`// readdir\nconst s = 'readdirSync Bun.Glob';\n`, 'fixture.ts'),
    ).toEqual([]);
  });
});

describe('findHotPathViolations', () => {
  test('fails on a test file that uses each banned form', async () => {
    const violations = await findHotPathViolations(root);
    const direct = violations.filter(
      (violation) => violation.filePath === 'src/banned-forms.test.ts',
    );
    const names = new Set(direct.map((violation) => violation.name));
    for (const name of [
      'Bun.Glob',
      'readdirSync',
      'readdir',
      'globSync',
      'fast-glob',
      'glob',
      '.scan(',
    ]) {
      expect(names.has(name)).toBe(true);
    }
    for (const violation of direct) {
      expect(violation.line).toBeGreaterThan(0);
      expect(violation.reachedFrom).toEqual(['src/banned-forms.test.ts']);
    }
  });

  test('fails on a helper that calls readdirSync and names the test that reaches it', async () => {
    const violations = await findHotPathViolations(root);
    const helper = violations.filter(
      (violation) => violation.filePath === 'src/helpers/list-files.ts',
    );
    expect(helper.length).toBeGreaterThan(0);
    expect(helper[0]?.name).toBe('readdirSync');
    expect(helper[0]?.reachedFrom).toEqual(['src/with-helper.test.ts']);
  });

  test('passes on slow and integration lane fixtures', async () => {
    const violations = await findHotPathViolations(root);
    const files = new Set(violations.map((violation) => violation.filePath));
    expect(files.has('src/lane.slow.test.ts')).toBe(false);
    expect(files.has('src/integration-lane.integration.test.ts')).toBe(false);
  });

  test('passes on a fixture that mentions the names only in a comment and a string', async () => {
    const violations = await findHotPathViolations(root);
    expect(
      violations.some((violation) => violation.filePath === 'src/comment-and-string.test.ts'),
    ).toBe(false);
  });

  test('does not follow imports out of the package root', async () => {
    const violations = await findHotPathViolations(root);
    expect(violations.some((violation) => violation.filePath.includes('outside'))).toBe(false);
  });
});
