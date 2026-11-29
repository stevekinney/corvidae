import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { environmentConfiguration } from '../environment-configuration.ts';
import { CAPTURE_DIRECTORY_NAME } from './docker-baseline-runner.ts';
import {
  MERGED_RECORD,
  SHARD_RECORD,
  parseShardArgument,
  readShardSet,
  type ShardRecord,
} from './shard-merge.ts';
import { RESULTS_FILE_NAME, incompleteRunReasons } from './suite-results.ts';
import { startRendererRun, terminalOutput, type Output } from './update-snapshots-docker.ts';

async function render(
  args: string[],
  startRun: typeof startRendererRun,
  output: Output,
): Promise<number> {
  const { values, tokens } = parseArgs({
    args,
    options: {
      shard: { type: 'string' },
      out: { type: 'string' },
      'source-directory': { type: 'string' },
    },
    tokens: true,
  });
  const shardOptions = tokens.filter((token) => token.kind === 'option' && token.name === 'shard');
  const shardOption = shardOptions[0];
  const { shard, total } = parseShardArgument(
    shardOptions.length === 1 && shardOption?.kind === 'option' && shardOption.inlineValue
      ? args[shardOption.index]
      : undefined,
  );
  const outDirectory = values.out;
  if (!outDirectory) throw new Error('render needs --out <directory>.');
  if (existsSync(outDirectory)) throw new Error(`${outDirectory} already exists.`);
  if (environmentConfiguration().cinderTestComponents?.trim()) {
    throw new Error('CINDER_TEST_COMPONENTS must be unset to render the full fixture suite.');
  }

  const sourceDirectory = values['source-directory'];
  const forwarded = [`--shard=${shard}/${total}`];
  const run =
    sourceDirectory === undefined
      ? await startRun('capture', forwarded)
      : await startRun('capture', forwarded, resolve(sourceDirectory));
  const source = join(run.runDirectory, 'out');
  mkdirSync(outDirectory, { recursive: true });
  for (const name of [CAPTURE_DIRECTORY_NAME, RESULTS_FILE_NAME]) {
    if (existsSync(join(source, name))) {
      cpSync(join(source, name), join(outDirectory, name), { recursive: true });
    }
  }
  const record: ShardRecord = {
    shard,
    total,
    sha: run.sha,
    exitCode: run.exitCode,
    hostLoad: run.hostLoad,
  };
  writeFileSync(join(outDirectory, SHARD_RECORD), `${JSON.stringify(record, null, 2)}\n`);
  output.stdout(`Shard ${shard} of ${total} exited ${run.exitCode}; output in ${outDirectory}.\n`);
  // The merge decides whether a container run produced a usable shard.
  return 0;
}

/** PNG paths relative to the capture directory, with portable separators. */
function imagePaths(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.png'))
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

function merge(args: string[], output: Output): number {
  const { values } = parseArgs({
    args,
    options: { in: { type: 'string' }, out: { type: 'string' }, sha: { type: 'string' } },
  });
  const { in: inDirectory, out: outDirectory, sha } = values;
  if (!inDirectory || !outDirectory || !sha) {
    throw new Error('merge needs --in <directory> --out <directory> --sha <sha>.');
  }
  if (existsSync(outDirectory)) throw new Error(`${outDirectory} already exists.`);

  const { shards, results, exitCode } = readShardSet(inDirectory, sha);
  const incomplete = incompleteRunReasons(results);
  if (incomplete.length > 0) throw new Error(incomplete.join(' '));

  const images = new Map<string, { directory: string; shard: number }>();
  for (const { directory, record } of shards) {
    const capture = join(directory, CAPTURE_DIRECTORY_NAME);
    if (!existsSync(capture)) continue;
    for (const path of imagePaths(capture)) {
      const previous = images.get(path);
      if (previous !== undefined) {
        throw new Error(`shards ${previous.shard} and ${record.shard} both rendered ${path}.`);
      }
      images.set(path, { directory: capture, shard: record.shard });
    }
  }
  if (images.size === 0) throw new Error('No fixture screenshots were captured.');

  for (const [path, source] of images) {
    const destination = join(outDirectory, CAPTURE_DIRECTORY_NAME, path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(source.directory, path), destination);
  }
  const record = { sha, exitCode, shards: shards.length };
  writeFileSync(join(outDirectory, MERGED_RECORD), `${JSON.stringify(record, null, 2)}\n`);
  output.stdout(
    `Merged ${images.size} fixture screenshots from ${shards.length} shards of ${sha}.\n`,
  );
  return 0;
}

function verifyRun(args: string[]): number {
  const { values } = parseArgs({
    args,
    options: { in: { type: 'string' }, sha: { type: 'string' } },
  });
  const { in: directory, sha } = values;
  if (!directory || !sha) throw new Error('verify-run needs --in <directory> --sha <sha>.');

  const path = join(directory, MERGED_RECORD);
  let record: unknown;
  try {
    record = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read or parse ${path}: ${String(error)}`, { cause: error });
  }
  if (
    typeof record !== 'object' ||
    record === null ||
    !('sha' in record) ||
    typeof record.sha !== 'string' ||
    !('exitCode' in record) ||
    typeof record.exitCode !== 'number' ||
    !Number.isSafeInteger(record.exitCode) ||
    !('shards' in record) ||
    typeof record.shards !== 'number' ||
    !Number.isSafeInteger(record.shards) ||
    record.shards < 1
  ) {
    throw new Error(`Invalid run record in ${path}.`);
  }
  if (record.sha !== sha) {
    throw new Error(`${path} records commit ${record.sha}; expected commit ${sha}.`);
  }
  if (record.exitCode !== 0) {
    throw new Error(`${path} records aggregate exit code ${record.exitCode}.`);
  }
  return 0;
}

function comparePasses(args: string[], output: Output): number {
  const { values } = parseArgs({
    args,
    options: { a: { type: 'string' }, b: { type: 'string' } },
  });
  if (!values.a || !values.b)
    throw new Error('compare-passes needs --a <directory> --b <directory>.');
  const a = join(values.a, CAPTURE_DIRECTORY_NAME);
  const b = join(values.b, CAPTURE_DIRECTORY_NAME);
  const left = new Set(imagePaths(a));
  const right = new Set(imagePaths(b));
  const differences = [...left.union(right)]
    .toSorted()
    .filter(
      (path) =>
        !left.has(path) ||
        !right.has(path) ||
        !readFileSync(join(a, path)).equals(readFileSync(join(b, path))),
    );
  if (differences.length > 0) {
    output.stderr(`renders of one commit differ: nondeterminism\n${differences.join('\n')}\n`);
    return 1;
  }
  output.stdout(`Both passes captured ${left.size} byte-identical fixture screenshots.\n`);
  return 0;
}

/** Run a visual-render CI command and report its exit status. */
export async function runVisualRender(
  [command, ...args]: readonly string[],
  startRun = startRendererRun,
  output = terminalOutput,
): Promise<number> {
  try {
    switch (command) {
      case 'render':
        return await render(args, startRun, output);
      case 'merge':
        return merge(args, output);
      case 'verify-run':
        return verifyRun(args);
      case 'compare-passes':
        return comparePasses(args, output);
      default:
        throw new Error('Usage: render-fixtures-ci.ts render|merge|verify-run|compare-passes …');
    }
  } catch (error) {
    output.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await runVisualRender(process.argv.slice(2));
