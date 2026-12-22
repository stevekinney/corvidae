import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  componentProducerInputs,
  metadataOutputs,
  producerReceiptPath,
  tokenProducerInputs,
  tokenProducerOutputs,
} from '../../../packages/component-tooling/scripts/lib/producer-inputs.ts';
import {
  captureProducerFiles,
  writeProducerReceipt,
} from '../../../packages/component-tooling/scripts/lib/producer-receipt.ts';
import { outcomeOf, rethrow } from '../../../scripts/module-scope-scenario.test-support.ts';

import {
  CINDER_GENERATED_OUTPUTS,
  CINDER_PACKAGE_NAME,
  TOKENS_GENERATED_OUTPUTS,
  TOKENS_PACKAGE_NAME,
  cinderGeneratedStaleness,
  ensureCinderGenerated,
  ensureTokensGenerated,
} from './ensure-cinder-generated.ts';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/**
 * A repository root holding the `@lostgradient/cinder` and `@lostgradient/tokens` workspaces with
 * every output, newer than their inputs. `directory` is where the Cinder workspace lives: the test
 * names no directory for it.
 */
function fixture(directory = 'components/core'): {
  root: string;
  cinder: string;
  tokens: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'corvidae-ensure-cinder-'));
  directories.push(root);
  const cinder = join(root, directory);
  const tokens = join(root, 'components/token-source');
  const touch = (path: string, seconds: number) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
    utimesSync(path, seconds, seconds);
  };
  touch(join(tokens, 'src/tokens/sets/colors.tokens.json'), 1_000);
  mkdirSync(join(tokens, 'scripts'), { recursive: true });
  writeFileSync(join(tokens, 'package.json'), JSON.stringify({ name: TOKENS_PACKAGE_NAME }));
  utimesSync(join(tokens, 'package.json'), 1_000, 1_000);
  for (const output of TOKENS_GENERATED_OUTPUTS) touch(join(tokens, output), 2_000);
  touch(join(cinder, 'src/index.ts'), 1_000);
  mkdirSync(join(cinder, 'scripts'), { recursive: true });
  touch(join(root, 'packages/component-tooling/scripts/generate.ts'), 1_000);
  touch(join(root, 'packages/component-tooling/src/schema.ts'), 1_000);
  touch(join(root, 'package.json'), 1_000);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['components/*'] }));
  utimesSync(join(root, 'package.json'), 1_000, 1_000);
  touch(join(root, 'bun.lock'), 1_000);
  touch(join(root, 'packages/component-tooling/package.json'), 1_000);
  touch(join(cinder, 'package.json'), 1_000);
  writeFileSync(join(cinder, 'package.json'), JSON.stringify({ name: CINDER_PACKAGE_NAME }));
  utimesSync(join(cinder, 'package.json'), 1_000, 1_000);
  for (const output of CINDER_GENERATED_OUTPUTS) touch(join(cinder, output), 2_000);
  recordTokens(root, tokens);
  recordCore(root, cinder, tokens);
  return { root, cinder, tokens };
}

function recordTokens(root: string, tokens: string) {
  const inputs = () => tokenProducerInputs(root, tokens);
  writeProducerReceipt(
    root,
    producerReceiptPath(tokens),
    captureProducerFiles(root, inputs()),
    inputs,
    tokenProducerOutputs(tokens),
  );
}

function recordCore(root: string, cinder: string, tokens: string) {
  const inputs = () => componentProducerInputs(root, cinder, true, tokens);
  writeProducerReceipt(
    root,
    producerReceiptPath(cinder),
    captureProducerFiles(root, inputs()),
    inputs,
    metadataOutputs(cinder),
  );
}

const tokenRecovery = await outcomeOf(async () => {
  const { root, cinder, tokens } = fixture();
  rmSync(join(tokens, TOKENS_GENERATED_OUTPUTS[0]!));
  rmSync(join(cinder, CINDER_GENERATED_OUTPUTS[0]!));
  const generated = await ensureTokensGenerated({
    root,
    generate: (directory) => {
      expect(directory).toBe(tokens);
      writeFileSync(join(tokens, TOKENS_GENERATED_OUTPUTS[0]!), '');
      recordTokens(root, tokens);
      return 0;
    },
  });
  expect(generated).toBe(true);
  expect(existsSync(join(cinder, CINDER_GENERATED_OUTPUTS[0]!))).toBe(false);
  expect(await ensureTokensGenerated({ root, generate: () => 1 })).toBe(false);
});

const familyRecovery = await outcomeOf(async () => {
  const { root, cinder, tokens } = fixture();
  const family = join(root, 'components/button');
  const component = join(family, 'src/components/button');
  mkdirSync(component, { recursive: true });
  writeFileSync(join(component, 'button.svelte'), 'one');
  writeFileSync(
    join(family, 'package.json'),
    JSON.stringify({
      name: '@lostgradient/button',
      scripts: { metadata: 'generate-component-artifacts' },
    }),
  );
  writeFileSync(
    join(cinder, 'package.json'),
    JSON.stringify({
      name: CINDER_PACKAGE_NAME,
      dependencies: { '@lostgradient/button': 'workspace:*' },
    }),
  );
  const inputs = () => componentProducerInputs(root, family, false, tokens);
  writeProducerReceipt(
    root,
    producerReceiptPath(family),
    captureProducerFiles(root, inputs()),
    inputs,
    metadataOutputs(family),
  );
  recordCore(root, cinder, tokens);
  expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
  expect(
    await ensureCinderGenerated({
      root,
      generate: () => {
        throw new Error('unexpected generation');
      },
    }),
  ).toBe(false);
  writeFileSync(join(component, 'new.ts'), 'new');
  expect(cinderGeneratedStaleness(cinder)).toContain('button');
  expect(await ensureCinderGenerated({ root, generate: () => 0 })).toBe(true);
});

test('token preparation repairs tokens without generating the component catalog', () =>
  rethrow(tokenRecovery));

test('family source membership triggers recovery but fresh files do not', () =>
  rethrow(familyRecovery));

const freshScenario = await (async () => {
  const { root } = fixture();
  let runs = 0;
  const generated = await ensureCinderGenerated({ root, generate: () => ((runs += 1), 0) });
  return { generated, runs };
})();

const generationScenario = await (async () => {
  const { root, cinder, tokens } = fixture();
  rmSync(join(tokens, 'src/tokens/resolved/dark.json'));
  const reason = cinderGeneratedStaleness(cinder);
  let runs = 0;
  const generated = await ensureCinderGenerated({
    root,
    generate: () => {
      runs += 1;
      writeFileSync(join(tokens, 'src/tokens/resolved/dark.json'), '');
      recordTokens(root, tokens);
      recordCore(root, cinder, tokens);
      return 0;
    },
  });
  const second = await ensureCinderGenerated({ root, generate: () => 1 });
  rmSync(join(tokens, 'src/styles/tokens-base.css'));
  const failure = await ensureCinderGenerated({ root, generate: () => 1 }).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { reason, runs, generated, second, failure };
})();

// The workspace is found by its package name, so a directory with another name still regenerates
// and a root with no such workspace is an error that names the identity.
const renamedScenario = await (async () => {
  const { root, cinder, tokens } = fixture('components/renamed-cinder');
  rmSync(join(tokens, 'src/tokens/resolved/dark.json'));
  const generatedIn: string[] = [];
  const generated = await ensureCinderGenerated({
    root,
    generate: (directory) => {
      generatedIn.push(directory);
      writeFileSync(join(tokens, 'src/tokens/resolved/dark.json'), '');
      recordTokens(root, tokens);
      recordCore(root, cinder, tokens);
      return 0;
    },
  });
  const empty = mkdtempSync(join(tmpdir(), 'corvidae-no-cinder-'));
  directories.push(empty);
  const missing = await ensureCinderGenerated({ root: empty, generate: () => 0 }).then(
    () => undefined,
    (error: unknown) => error,
  );
  // A root with Cinder but no tokens workspace fails at once, before any lock is taken.
  const withoutTokens = mkdtempSync(join(tmpdir(), 'corvidae-no-tokens-'));
  directories.push(withoutTokens);
  mkdirSync(join(withoutTokens, 'components/core'), { recursive: true });
  writeFileSync(
    join(withoutTokens, 'package.json'),
    JSON.stringify({ workspaces: ['components/*'] }),
  );
  writeFileSync(
    join(withoutTokens, 'components/core/package.json'),
    JSON.stringify({ name: CINDER_PACKAGE_NAME }),
  );
  const missingTokens = await ensureCinderGenerated({ root: withoutTokens }).then(
    () => undefined,
    (error: unknown) => error,
  );
  return { cinder, generatedIn, generated, missing, missingTokens, withoutTokens };
})();

test('a root with no tokens workspace is an error that names it, with no lock taken', () => {
  expect(renamedScenario.missingTokens).toBeInstanceOf(Error);
  expect((renamedScenario.missingTokens as Error).message).toContain(TOKENS_PACKAGE_NAME);
  expect(existsSync(join(renamedScenario.withoutTokens, 'components/core/.generate-lock'))).toBe(
    false,
  );
});

test('the workspace is found by its package name, not its directory', () => {
  expect(renamedScenario.generated).toBe(true);
  expect(renamedScenario.generatedIn).toEqual([renamedScenario.cinder]);
  expect(renamedScenario.missing).toBeInstanceOf(Error);
  expect((renamedScenario.missing as Error).message).toContain(CINDER_PACKAGE_NAME);
});

test('fresh generated files are left alone: the generator is not run', () => {
  expect(freshScenario).toEqual({ generated: false, runs: 0 });
});

test('a missing output runs the generator once, and a failing generator is an error', () => {
  expect(generationScenario.reason).toContain('token producer evidence');
  expect(generationScenario.generated).toBe(true);
  expect(generationScenario.runs).toBe(1);
  expect(generationScenario.second).toBe(false);
  expect(generationScenario.failure).toBeInstanceOf(Error);
  expect((generationScenario.failure as Error).message).toContain('metadata task failed');
});

// The manifest reads package-level rule claims from `rules.meta.json` at the root of core and of
// each workspace it vendors, so the freshness check counts those files as inputs. A workspace
// without one is normal.
test.each([
  { workspace: 'core', directory: 'components/core' },
  { workspace: 'foundation', directory: 'components/foundation' },
  { workspace: 'tokens', directory: 'components/token-source' },
])('a rule file in $workspace that changes or appears after generation is stale', (scenario) => {
  const { root, cinder } = fixture();
  const file = join(root, scenario.directory, 'rules.meta.json');
  // No rule file at all is fresh, whichever workspace could hold one.
  expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
  // A file created after the outputs were generated is newer than them.
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{}');
  utimesSync(file, 3_000, 3_000);
  expect(cinderGeneratedStaleness(cinder)).toContain('evidence');
  // Restoring an old timestamp cannot hide a new input.
  utimesSync(file, 1_500, 1_500);
  expect(cinderGeneratedStaleness(cinder)).toContain('evidence');
  // Editing it after generation makes the outputs stale again.
  writeFileSync(file, '{"rules":[]}');
  utimesSync(file, 4_000, 4_000);
  expect(cinderGeneratedStaleness(cinder)).toContain('evidence');
});
