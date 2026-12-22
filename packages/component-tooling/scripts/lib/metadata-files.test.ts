import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import {
  componentMetadataPath,
  publishStagedMetadata,
  relocatedJsonDocument,
  reuseUnchangedMetadata,
} from './metadata-files.ts';
import { captureProducerFiles } from './producer-receipt.ts';

const repositoryRoot = resolve(import.meta.dir, '../../../..');

test('a later publication failure restores earlier metadata and receipts', () => {
  const scratch = join(repositoryRoot, 'tmp/chef/cinder-d');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'batch-rollback-'));
  try {
    const stage = join(root, 'stage');
    const staged = join(stage, 'metadata');
    const live = join(root, 'live');
    const receipt = join(root, 'receipt');
    mkdirSync(staged, { recursive: true });
    mkdirSync(live);
    writeFileSync(join(staged, 'result'), 'new');
    writeFileSync(join(live, 'result'), 'old');
    writeFileSync(receipt, 'old receipt');
    expect(() =>
      publishStagedMetadata(
        [
          {
            stage,
            stagedMetadata: staged,
            liveMetadata: live,
            receiptPath: receipt,
            inputs: [],
            outputs: [],
          },
          {
            stage: root,
            stagedMetadata: join(root, 'missing'),
            liveMetadata: join(root, 'other'),
            outputs: [],
          },
        ],
        () => {},
      ),
    ).toThrow();
    expect(readFileSync(join(live, 'result'), 'utf8')).toBe('old');
    expect(readFileSync(receipt, 'utf8')).toBe('old receipt');
    rmSync(live, { recursive: true });
    rmSync(receipt);
    mkdirSync(staged, { recursive: true });
    expect(() =>
      publishStagedMetadata(
        [
          {
            stage,
            stagedMetadata: staged,
            liveMetadata: live,
            receiptPath: receipt,
            inputs: [],
            outputs: [],
          },
          {
            stage: root,
            stagedMetadata: join(root, 'missing'),
            liveMetadata: join(root, 'other'),
            outputs: [],
          },
        ],
        () => {},
      ),
    ).toThrow();
    expect(existsSync(live)).toBe(false);
    expect(existsSync(receipt)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('failed input validation leaves the complete live generation untouched', () => {
  const scratch = join(repositoryRoot, 'tmp/chef/cinder-d');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'publication-failure-'));
  try {
    const live = join(root, 'live');
    const stage = join(root, 'stage');
    const staged = join(stage, '.metadata');
    mkdirSync(live, { recursive: true });
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(live, 'result.json'), 'previous');
    writeFileSync(join(staged, 'result.json'), 'candidate');
    const input = join(root, 'input');
    writeFileSync(input, 'original');
    const initial = captureProducerFiles(root, [input]);
    writeFileSync(input, 'changed');
    expect(() =>
      publishStagedMetadata(
        [{ stage, stagedMetadata: staged, liveMetadata: live, outputs: [] }],
        () => {
          if (JSON.stringify(captureProducerFiles(root, [input])) !== JSON.stringify(initial))
            throw new Error('Producer inputs changed during generation');
        },
      ),
    ).toThrow('Producer inputs changed');
    expect(readFileSync(join(live, 'result.json'), 'utf8')).toBe('previous');
    expect(readFileSync(join(staged, 'result.json'), 'utf8')).toBe('candidate');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('publication preserves unchanged files while replacing changed and obsolete files', () => {
  const scratch = join(repositoryRoot, 'tmp/chef/cinder-d');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'publication-'));
  try {
    const live = join(root, 'live');
    const stage = join(root, 'stage');
    mkdirSync(join(live, 'component'), { recursive: true });
    mkdirSync(join(stage, 'component'), { recursive: true });
    writeFileSync(join(live, 'component', 'same.json'), 'same');
    writeFileSync(join(live, 'component', 'changed.json'), 'old');
    writeFileSync(join(live, 'obsolete.json'), 'obsolete');
    writeFileSync(join(stage, 'component', 'same.json'), 'same');
    writeFileSync(join(stage, 'component', 'changed.json'), 'new');
    const original = statSync(join(live, 'component', 'same.json'));
    reuseUnchangedMetadata(stage, live);
    renameSync(live, join(root, 'previous'));
    renameSync(stage, live);
    const retained = statSync(join(live, 'component', 'same.json'));
    expect(retained.ino).toBe(original.ino);
    expect(retained.mtimeMs).toBe(original.mtimeMs);
    expect(readFileSync(join(live, 'component', 'changed.json'), 'utf8')).toBe('new');
    expect(existsSync(join(live, 'obsolete.json'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('relocatedJsonDocument', () => {
  // Chat and Editor copy each authored `<id>.examples.json` into `.metadata/<id>/`. The
  // authored `$schema` is relative to the component directory, so an unchanged copy points outside
  // the repository; the copy must name the same schema file.
  for (const pkg of ['chat', 'editor']) {
    test(`a copied ${pkg} examples document names a schema file that exists`, () => {
      const packageRoot = join(repositoryRoot, 'components', pkg);
      const authored = [...new Bun.Glob('src/**/*.examples.json').scanSync({ cwd: packageRoot })];
      expect(authored.length).toBeGreaterThan(0);
      const unresolved: string[] = [];
      for (const file of authored) {
        const from = join(packageRoot, file);
        const id = file
          .split('/')
          .at(-1)!
          .replace(/\.examples\.json$/, '');
        const to = componentMetadataPath(packageRoot, id, 'examples');
        const copy = JSON.parse(relocatedJsonDocument(readFileSync(from, 'utf8'), from, to)) as {
          $schema?: string;
        };
        if (copy.$schema === undefined) continue;
        const schemaFile = resolve(dirname(to), copy.$schema);
        if (!existsSync(schemaFile)) unresolved.push(`${file} -> ${copy.$schema}`);
      }
      expect(unresolved).toEqual([]);
    });
  }

  test('a generated Cinder examples document names a schema file that exists', () => {
    const target = componentMetadataPath(
      join(repositoryRoot, 'components/core'),
      'button',
      'examples',
    );
    const document = JSON.parse(readFileSync(target, 'utf8')) as { $schema: string };
    expect(existsSync(resolve(dirname(target), document.$schema))).toBe(true);
  });

  // The `./<id>/constraints` export names the `metadata` task's copy of `<id>.constraints.json`.
  test('a copied constraints document names a schema file that exists', () => {
    const packageRoot = join(repositoryRoot, 'components', 'button');
    const authored = [...new Bun.Glob('src/**/*.constraints.json').scanSync({ cwd: packageRoot })];
    expect(authored.length).toBeGreaterThan(0);
    for (const file of authored) {
      const from = join(packageRoot, file);
      const id = file
        .split('/')
        .at(-1)!
        .replace(/\.constraints\.json$/, '');
      const to = componentMetadataPath(packageRoot, id, 'constraints');
      expect(to).toEndWith(`.metadata/${id}/constraints.json`);
      const copy = JSON.parse(relocatedJsonDocument(readFileSync(from, 'utf8'), from, to)) as {
        $schema: string;
      };
      expect(existsSync(resolve(dirname(to), copy.$schema))).toBe(true);
    }
  });

  test('keeps every other field and leaves a document with no relative $schema as it was', () => {
    const from = '/repo/components/demo/src/components/demo/demo.examples.json';
    const to = '/repo/components/demo/.metadata/demo/examples.json';
    const relocated = JSON.parse(
      relocatedJsonDocument(
        JSON.stringify({ $schema: '../../schemas/examples.schema.json', component: 'demo' }),
        from,
        to,
      ),
    );
    expect(relocated).toEqual({
      $schema: '../../src/schemas/examples.schema.json',
      component: 'demo',
    });
    const remote = '{"$schema":"https://example.com/schema.json","component":"demo"}';
    expect(relocatedJsonDocument(remote, from, to)).toBe(remote);
    const none = '{"component":"demo"}';
    expect(relocatedJsonDocument(none, from, to)).toBe(none);
  });
});
