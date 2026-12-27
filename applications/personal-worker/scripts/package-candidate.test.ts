/** COR-3285: the parts of the candidate build that need no process. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  createTemporaryDirectory,
  removeTemporaryPath,
} from '@lostgradient/testing/temporary-path';
import { afterAll, describe, expect, test } from 'bun:test';

import {
  copiedCode,
  packageDirectoryOf,
  parseCandidateArguments,
  requireEmptyDirectory,
  thirdPartyNotices,
} from './package-candidate.ts';

const root = createTemporaryDirectory('package-candidate');
afterAll(() => removeTemporaryPath(root));

function packageAt(name: string, manifest: object, files: Record<string, string> = {}): string {
  const directory = join(root, name);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name, ...manifest }));
  for (const [file, content] of Object.entries(files))
    writeFileSync(join(directory, file), content);
  return directory;
}

describe('arguments', () => {
  test('a version and a folder', () => {
    expect(parseCandidateArguments(['--version', '0.1.0-candidate.1', '--out', '/out'])).toEqual({
      version: '0.1.0-candidate.1',
      out: '/out',
    });
  });

  test.each(['0.0.0', '0.0.0-candidate.1'])('%s is refused', (version) => {
    expect(() => parseCandidateArguments(['--version', version, '--out', '/out'])).toThrow(
      'unbuilt source',
    );
  });

  test.each(['1', '1.2', 'v1.2.3', '1.2.3+build', '01.2.3', '1.2.3-', 'latest'])(
    '%s is not a version',
    (version) => {
      expect(() => parseCandidateArguments(['--version', version, '--out', '/out'])).toThrow(
        'Not a version',
      );
    },
  );

  test.each([
    [['--version', '1.0.0']],
    [['--out', '/out']],
    [['--version', '1.0.0', '--out']],
    [['--version', '1.0.0', '--out', '/out', '--publish', 'yes']],
    [['--version', '1.0.0', '--version', '1.0.1', '--out', '/out']],
  ])('%j is refused', (argumentList) => {
    expect(() => parseCandidateArguments(argumentList)).toThrow('Usage:');
  });
});

test('only a missing or empty folder takes a candidate', () => {
  const empty = join(root, 'empty');
  mkdirSync(empty);
  requireEmptyDirectory(join(root, 'missing'));
  requireEmptyDirectory(empty);
  writeFileSync(join(empty, '.hidden'), '');
  expect(() => requireEmptyDirectory(empty)).toThrow('not empty');
  expect(() => requireEmptyDirectory(join(empty, '.hidden'))).toThrow('Not a folder');
});

describe('third-party notices', () => {
  test('a package that ships its license text gives the text, and any notice', () => {
    const directory = packageAt(
      'with-text',
      { version: '1.0.0', license: 'Apache-2.0' },
      { 'LICENSE.md': 'THE LICENSE TEXT\r\n', NOTICE: 'THE NOTICE TEXT' },
    );
    const notices = thirdPartyNotices([directory]);
    expect(notices.text).toContain('## with-text 1.0.0\n\nTHE LICENSE TEXT\n\nTHE NOTICE TEXT\n');
    expect(notices.packages).toEqual([
      { name: 'with-text', version: '1.0.0', license: 'Apache-2.0' },
    ]);
  });

  test('a package that ships none gives its declared license', () => {
    const directory = packageAt(
      'declared-only',
      { version: '2.0.0', license: 'ISC' },
      { NOTICE: 'A NOTICE IS NOT A LICENSE' },
    );
    expect(thirdPartyNotices([directory]).text).toContain(
      'ships no license text. Its declared license is ISC.\n\nA NOTICE IS NOT A LICENSE\n',
    );
  });

  test('a package with neither fails', () => {
    const directory = packageAt('neither', { version: '3.0.0' }, { 'README.md': 'MIT' });
    expect(() => thirdPartyNotices([directory])).toThrow(
      'neither@3.0.0 ships no license text and declares no license.',
    );
  });
});

describe('copied code', () => {
  /** A source file of the installed package `host`, at `path` inside it. */
  function sourceOf(path: string, content = ''): string {
    const directory = packageAt(join('copies', 'node_modules', 'host'), { version: '4.0.0' });
    const source = join(directory, path);
    mkdirSync(join(source, '..'), { recursive: true });
    writeFileSync(source, content);
    return source;
  }
  const entry = { license: 'MIT', licenseFile: '/notice.txt' };

  test('a `.pnpm` marker names a copy, plain, scoped or with its peers', () => {
    const source = sourceOf(
      'dist/marked.mjs',
      [
        '//#region ../../node_modules/.pnpm/plain@1.2.3/node_modules/plain/index.js',
        '//#region ../../node_modules/.pnpm/@scope+name@2.0.0-rc.1/node_modules/@scope/name/a.js',
        '//#region ../../node_modules/.pnpm/peered@3.0.1_plain@1.2.3/node_modules/peered/a.js',
      ].join('\n'),
    );
    const marked = new Map(
      ['plain@1.2.3', '@scope/name@2.0.0-rc.1', 'peered@3.0.1'].map((key) => [key, entry]),
    );
    expect(copiedCode([source], { marked, folders: new Map() })).toEqual([
      { name: 'plain', version: '1.2.3', ...entry },
      { name: '@scope/name', version: '2.0.0-rc.1', ...entry },
      { name: 'peered', version: '3.0.1', ...entry },
    ]);
  });

  test('a marker nothing lists fails', () => {
    const source = sourceOf('dist/new.mjs', '// node_modules/.pnpm/unlisted@9.9.9/x.js');
    expect(() => copiedCode([source], { marked: new Map(), folders: new Map() })).toThrow(
      'No notice is listed for unlisted@9.9.9, copied into host/dist/new.mjs.',
    );
  });

  test('a listed folder is a copy, with the license file beside it', () => {
    const source = sourceOf('_vendor/parser/index.js');
    const folders = new Map([
      ['host/_vendor/parser', { name: 'parser', license: 'MIT', licenseFile: 'src/LICENSE' }],
    ]);
    expect(copiedCode([source], { marked: new Map(), folders })).toEqual([
      {
        name: 'parser',
        version: 'copied into host 4.0.0',
        license: 'MIT',
        licenseFile: join(root, 'copies', 'node_modules', 'host', 'src', 'LICENSE'),
      },
    ]);
  });

  test('a vendor folder nothing lists fails', () => {
    const source = sourceOf('_vendor/other/index.js');
    expect(() => copiedCode([source], { marked: new Map(), folders: new Map() })).toThrow(
      'No notice is listed for the copy in host/_vendor/other/index.js.',
    );
  });

  test('a copy gives its text among the notices', () => {
    const licenseFile = join(root, 'copied.txt');
    writeFileSync(licenseFile, 'COPIED TEXT\n');
    const notices = thirdPartyNotices(
      [],
      [{ name: 'copied', version: '1.0.0', license: 'MIT', licenseFile }],
    );
    expect(notices.text).toContain('## copied 1.0.0\n\nCOPIED TEXT\n');
    expect(notices.packages).toEqual([{ name: 'copied', version: '1.0.0', license: 'MIT' }]);
  });
});

test('an installed source belongs to the package named after the last node_modules', () => {
  const stored = join(root, 'node_modules', '.bun', 'a@1', 'node_modules');
  expect(packageDirectoryOf(join(stored, 'plain', 'dist', 'esm', 'index.js'))).toBe(
    join(stored, 'plain'),
  );
  expect(packageDirectoryOf(join(stored, '@scope', 'name', 'index.js'))).toBe(
    join(stored, '@scope', 'name'),
  );
  const workspace = packageAt('workspace', { version: '1.0.0' });
  expect(packageDirectoryOf(join(workspace, 'src', 'deep', 'index.ts'))).toBe(workspace);
});
