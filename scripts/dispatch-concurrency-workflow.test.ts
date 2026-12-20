import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function unitScript(): string {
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

  // COR-2643's host export conditions are checked by executing the actual runner in
  // `chef/targeted-unit.integration.test.ts`, alongside the UI lane's conditions.
});
