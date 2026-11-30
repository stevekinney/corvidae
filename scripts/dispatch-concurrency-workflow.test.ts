import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function workflow(name: string): string {
  return readFileSync(resolve(import.meta.dir, '..', '.github/workflows', name), 'utf8');
}

function unitScript(): string {
  expect(workflow('targeted-checks.yml')).toContain(
    'bun scripts/chef/ci-replay.ts run -- bash scripts/chef/targeted-unit.sh',
  );
  return readFileSync(resolve(import.meta.dir, 'chef/targeted-unit.sh'), 'utf8');
}

describe('targeted checks workflow', () => {
  // The lane order (prepare, test, verify) is covered by `chef/targeted-unit.integration.test.ts`.
  test('the root test:browser-fixtures script verifies the curated build', () => {
    const rootScript = readFileSync(resolve(import.meta.dir, '..', 'package.json'), 'utf8');
    expect(rootScript).toContain('verify-curated-build.ts');
  });

  // A dispatch without unit_config ran Interborough UI tests DOM-less (run 44371426895).
  test('an Interborough unit run outside src/host defaults to bunfig.ui.toml', () => {
    const job = unitScript();
    expect(job).toContain('[ "$UNIT_WORKSPACE" = applications/interborough ]');
    expect(job).toContain('src/host|src/host/*|fixtures|fixtures/*) host=1');
    expect(job).toContain('UNIT_CONFIG=./bunfig.ui.toml');
  });

  // COR-2643: run 45023128727's host lane passed `--conditions browser`, under which Prettier
  // resolves to its standalone build and `bureau-client-generation.test.ts` could not load.
  test('an Interborough host lane runs with no export conditions, as its test script does', () => {
    const job = unitScript();
    const hostLane =
      'if [ -z "$UNIT_CONFIG" ] && [ "$UNIT_WORKSPACE" = applications/interborough ]; then\n  conditions=()';
    expect(job).toContain('conditions=(--conditions browser --conditions svelte)');
    expect(job).toContain(hostLane);
    expect(job).toContain('"${config[@]}" "${conditions[@]}" "${paths[@]}"');
    // The host lane's conditions are decided after the config default, which leaves UNIT_CONFIG
    // empty only for a host path.
    expect(job.indexOf(hostLane)).toBeGreaterThan(job.indexOf('UNIT_CONFIG=./bunfig.ui.toml'));
  });
});
