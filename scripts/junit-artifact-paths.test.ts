import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { curatedVerificationArguments } from '../components/examples/browser/fixture-support/scripts/verify-curated-build.ts';
import { workspaceParentDirectories } from './workspace-directories.ts';

const root = join(import.meta.dir, '..');
const workflow = Bun.file(join(root, '.github/workflows/main.yml'));
const reportPathPatterns = [
  'test-output/junit/*.xml',
  ...workspaceParentDirectories.map((directory) => `${directory}/*/test-output/junit/*.xml`),
];

function writeReport(directory: string, path: string): string {
  const report = join(directory, path);
  mkdirSync(join(report, '..'), { recursive: true });
  writeFileSync(report, '<testsuites />');
  return relative(directory, report);
}

function configuredReportPathBlocks(source: string): string[] {
  return [
    ...source.matchAll(
      /name: junit-(?:root|tests-\$\{\{ strategy\.job-index \}\})\n          overwrite: true\n          path: \|\n((?:            .+\n)+)/g,
    ),
  ].map(([, paths = '']) =>
    paths
      .split('\n')
      .filter(Boolean)
      .map((path) => path.trim())
      .join('\n'),
  );
}

function selectedReports(directory: string, patterns = reportPathPatterns): string[] {
  return patterns
    .flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: directory, onlyFiles: true })])
    .toSorted();
}

describe('JUnit artifact paths', () => {
  test('bound discovery to root, workspaces, and browser fixtures without descending dependencies', async () => {
    const fixture = mkdtempSync(join(tmpdir(), 'junit-artifact-paths-'));
    try {
      const expected = [
        writeReport(fixture, 'test-output/junit/root.xml'),
        writeReport(fixture, 'testing/testing/test-output/junit/fixtures.xml'),
        ...workspaceParentDirectories.map((parent) =>
          writeReport(fixture, `${parent}/existing/test-output/junit/existing.xml`),
        ),
        writeReport(fixture, 'packages/newly-added/test-output/junit/new.xml'),
      ].toSorted();
      writeReport(fixture, 'packages/newly-added/node_modules/noise/test-output/junit/noise.xml');
      writeReport(fixture, 'nested/dependency/test-output/junit/noise.xml');
      mkdirSync(join(fixture, 'linked-dependency'), { recursive: true });
      writeReport(fixture, 'linked-dependency/test-output/junit/noise.xml');
      symlinkSync(
        join(fixture, 'linked-dependency'),
        join(fixture, 'packages/newly-added/node_modules/linked-dependency'),
      );

      expect(selectedReports(fixture)).toEqual(expected);
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  });

  test('keeps both JUnit uploads aligned with the workspace directory contract', async () => {
    const expected = reportPathPatterns.join('\n');
    expect(configuredReportPathBlocks(await workflow.text())).toEqual([expected, expected]);
  });

  test('the Interborough CI lanes cover its complete test command', async () => {
    const manifest = (await Bun.file(
      join(root, 'applications/interborough/package.json'),
    ).json()) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts['test']).toBe(
      `${manifest.scripts['test:host']} && ${manifest.scripts['test:ui']}`,
    );
    expect(manifest.scripts['test:host']).toContain('bun-test-junit.ts');
    expect(manifest.scripts['test:ui']).toContain('run-ui-shards.ts');
  });
});

test('the pull request upload admits both curated build reports', async () => {
  const source = await Bun.file(join(root, '.github/workflows/pull-request.yml')).text();
  const workflow = Bun.YAML.parse(source) as {
    jobs: { tests: { steps: { id?: string; with?: { path?: string } }[] } };
  };
  const upload = workflow.jobs.tests.steps.find((step) => step.id === 'junit');
  const patterns = (upload?.with?.path ?? '').split('\n').filter(Boolean);
  const fixture = mkdtempSync(join(tmpdir(), 'junit-curated-upload-'));
  try {
    const expected = [true, false]
      .map((development) =>
        writeReport(fixture, relative(root, curatedVerificationArguments(development).reportPath)),
      )
      .toSorted();
    writeReport(fixture, 'components/examples/node_modules/noise/test-output/junit/noise.xml');
    expect(selectedReports(fixture, patterns)).toEqual(expected);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test('the fixture job retains reports from the relocated curated build', async () => {
  const source = await workflow.text();
  const artifact = source
    .split('name: junit-root-browser-fixtures')[1]
    ?.split('if-no-files-found:')[0];
  expect(artifact).toContain('components/examples/browser/fixture-support/test-output/junit/*.xml');
});
