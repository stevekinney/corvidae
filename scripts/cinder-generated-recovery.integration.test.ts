import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { publishedBrowserBuildDirectory } from '../applications/interborough/src/host/build-info.ts';
import {
  CINDER_GENERATED_OUTPUTS,
  TOKENS_GENERATED_OUTPUTS,
} from '../components/core/scripts/ensure-cinder-generated.ts';
import { HangGuardProgress, spawnWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { linkNodeModules } from './chef/text-guards.ts';
import { outcomeOf, rethrow } from './module-scope-scenario.test-support.ts';

// Cinder's generated files are not tracked, so a fresh checkout has none. Interborough's build
// entry, which the release build and the design-review capture call without Turbo, must regenerate
// them. No CI lane takes that path cold: every browser shard reaches the build through Turbo, whose
// cache restores Cinder's `metadata` outputs with fresh modification times first.
//
// The other entry points that skip Turbo call the same `ensureCinderGenerated()`, so one cold
// regeneration stands for them. What decides whether it regenerates (missing or stale outputs, and
// reuse when they are fresh) is covered by `components/core/scripts/ensure-cinder-generated.slow
// .test.ts` and `.integration.test.ts`, and `scripts/cinder-generated-consumers.test.ts` checks that
// every Turbo task and root script reaching Cinder generates it first.
//
// The scenario runs in an isolated detached worktree of HEAD, never the shared checkout: another
// test, a parallel Turbo task or another session reads the real files, and deleting them under it
// would be a flake. The worktree has no generated files (they are untracked), which is the fresh
// checkout under test. It borrows this checkout's installed `node_modules` rather than installing
// its own, and is removed afterwards.

const root = join(import.meta.dir, '..');
const progress = new HangGuardProgress();

async function run(command: string[], cwd: string): Promise<{ code: number; output: string }> {
  const child = spawnWithHangGuard(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  progress.progressed();
  return { code, output: `${stdout}${stderr}` };
}

let setup: { code: number; output: string } | undefined;
let freshMissing: string[] = [];
let buildResult: { code: number; output: string; missing: string[]; built: boolean } | undefined;

async function verifyRecovery(): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), 'corvidae-recovery-'));
  const copy = join(scratch, 'checkout');
  const cinder = join(copy, 'components/core');
  const tokens = join(copy, 'components/tokens');
  const missing = () => [
    ...TOKENS_GENERATED_OUTPUTS.filter((output) => !existsSync(join(tokens, output))),
    ...CINDER_GENERATED_OUTPUTS.filter((output) => !existsSync(join(cinder, output))),
  ];
  try {
    const added = await run(['git', 'worktree', 'add', '--detach', copy, 'HEAD'], root);
    if (added.code !== 0) return void (setup = added);
    linkNodeModules(root, copy);
    setup = { code: 0, output: '' };
    // Fresh checkout: nothing generated yet.
    freshMissing = missing();
    const output = join(scratch, 'build');
    const build = await run(
      ['bun', 'scripts/build.ts', '--outdir', output],
      join(copy, 'applications/interborough'),
    );
    const published = publishedBrowserBuildDirectory(output);
    buildResult = {
      ...build,
      missing: missing(),
      built:
        published !== undefined &&
        existsSync(join(published, 'documents/current.json')) &&
        existsSync(join(published, 'private/current.json')),
    };
  } finally {
    await run(['git', 'worktree', 'remove', '--force', copy], root);
    await rm(scratch, { recursive: true, force: true });
  }
}

const scenario = await outcomeOf(verifyRecovery, undefined, progress);

test('the isolated checkout is created with no generated files', () => {
  rethrow(scenario);
  expect(setup?.code, setup?.output).toBe(0);
  // The copy starts as a fresh checkout: every generated file is absent.
  expect(freshMissing).toEqual([...TOKENS_GENERATED_OUTPUTS, ...CINDER_GENERATED_OUTPUTS]);
});

test("Interborough's build entry regenerates Cinder's files and builds", () => {
  rethrow(scenario);
  expect(buildResult?.code, buildResult?.output).toBe(0);
  expect(buildResult?.built).toBe(true);
  expect(buildResult?.missing).toEqual([]);
});
