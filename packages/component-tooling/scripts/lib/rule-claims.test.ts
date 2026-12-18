import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import Ajv from 'ajv/dist/2020.js';

import {
  buildComponentMetaSchema,
  COMPONENT_PACKAGE_ROOTS,
  parseComponentMeta,
  readComponentMeta,
  readPackageMeta,
} from './component-meta.ts';
import {
  buildRulesMetaSchema,
  isLoupeRule,
  LOUPE_RULES_VERSION,
  loupeRuleIds,
  PACKAGE_RULES_FILE,
  parseRuleClaims,
  readPackageRules,
  VENDORED_WORKSPACES,
} from './rule-claims.ts';

const REPOSITORY_ROOT = join(import.meta.dir, '../../../..');

const component = {
  $schema: '../../schemas/component-meta.schema.json',
  category: 'action',
  status: 'stable',
  purpose: 'A fixture.',
  tags: [],
  useWhen: [],
  avoidWhen: [],
  related: [],
};

const defaultClaim = {
  id: 'UI-279',
  handling: 'default',
  note: 'Handled.',
  test: 'fixture.test.ts',
};

/** A rule ID the pinned index lacks, chosen from the index so the test names no rule. */
const absentRule = (() => {
  for (let number = 999; number > 0; number -= 1) {
    const id = `UI-${String(number).padStart(3, '0')}`;
    if (!isLoupeRule(id)) return id;
  }
  throw new Error('the pinned index lists every rule');
})();

const directories: string[] = [];
function fixtureDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'cinder-rule-claims-'));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('the metadata schema and the reader reject the same claims', () => {
  const ajv = new Ajv({ allErrors: true, strict: true });
  const validate = ajv.compile(buildComponentMetaSchema());

  const accepted = { ...component, rules: [defaultClaim] };

  test('accepts a default claim with its test, an option claim naming the option, and a caller claim', () => {
    for (const rules of [
      [defaultClaim],
      [{ ...defaultClaim, handling: 'option', option: 'wrap' }],
      [{ id: 'UI-002', handling: 'caller', note: 'The page must.' }],
    ]) {
      expect(validate({ ...component, rules })).toBe(true);
      expect(parseComponentMeta({ ...component, rules }, 'fixture', 'fixture.meta.json').ok).toBe(
        true,
      );
    }
    expect(validate(accepted)).toBe(true);
  });

  test.each([
    {
      row: 'a handling other than default, option or caller',
      claim: { ...defaultClaim, handling: 'always' },
    },
    { row: 'a missing note', claim: { id: 'UI-279', handling: 'caller' } },
    { row: 'an empty note', claim: { ...defaultClaim, note: '' } },
    { row: 'an option entry with no option named', claim: { ...defaultClaim, handling: 'option' } },
    { row: 'an option named on a default entry', claim: { ...defaultClaim, option: 'wrap' } },
    {
      row: 'a default entry with no test',
      claim: { id: 'UI-279', handling: 'default', note: 'x' },
    },
    { row: 'a rule ID that is not UI-NNN', claim: { ...defaultClaim, id: 'rule-279' } },
    { row: 'a field the entry does not have', claim: { ...defaultClaim, subject: 'formatDate' } },
  ])('rejects $row', ({ claim }) => {
    const value = { ...component, rules: [claim] };
    expect(validate(value)).toBe(false);
    expect(parseComponentMeta(value, 'fixture', 'fixture.meta.json').ok).toBe(false);
  });

  test('rejects an empty rules list', () => {
    expect(validate({ ...component, rules: [] })).toBe(false);
    expect(parseComponentMeta({ ...component, rules: [] }, 'fixture', 'fixture.meta.json').ok).toBe(
      false,
    );
  });
});

describe('the package rules schema', () => {
  const validate = new Ajv({ allErrors: true, strict: true }).compile(buildRulesMetaSchema());
  const claim = { subject: 'formatTimeOfDay', ...defaultClaim };

  test('takes the same entry plus the subject it is about', () => {
    expect(validate({ $schema: 'x', rules: [claim] })).toBe(true);
  });

  test.each([
    {
      row: 'a missing subject',
      value: { $schema: 'x', rules: [{ ...claim, subject: undefined }] },
    },
    {
      row: 'an option entry with no option',
      value: { $schema: 'x', rules: [{ ...claim, handling: 'option' }] },
    },
    { row: 'no claim at all', value: { $schema: 'x', rules: [] } },
  ])('rejects $row', ({ value }) => {
    expect(validate(value)).toBe(false);
  });
});

describe('a claim states when it holds (conditions)', () => {
  const validate = new Ajv({ allErrors: true, strict: true }).compile(buildComponentMetaSchema());
  const valid = (conditions: unknown) => ({
    ...component,
    rules: [{ ...defaultClaim, conditions }],
  });

  test.each([
    ['pointer: coarse'],
    ['pointer: fine'],
    ['hover: none'],
    ['theme: dark'],
    ['width: container under 32rem'],
    ['sheet: docked'],
    ['pointer: coarse', 'theme: light'],
  ])('accepts %s, and reads it back unchanged', (...conditions: unknown[]) => {
    expect(validate(valid(conditions))).toBe(true);
    const parsed = parseRuleClaims(valid(conditions).rules, 'rules');
    expect(parsed as unknown).toEqual([{ ...defaultClaim, conditions }]);
  });

  test.each([
    { row: 'an unknown key', conditions: ['viewport: 375'] },
    { row: 'a key with no value', conditions: ['pointer'] },
    { row: 'a free-text key with an empty value', conditions: ['sheet: '] },
    { row: 'a string with no key prefix', conditions: ['docked'] },
    { row: 'a key the ledger spells with a capital', conditions: ['Sheet: docked'] },
    { row: 'a value the key does not take', conditions: ['pointer: loud'] },
    { row: 'prose the ledger would accept', conditions: ['the toggle spans the viewer'] },
    { row: 'an empty list', conditions: [] },
    { row: 'a repeated condition', conditions: ['theme: dark', 'theme: dark'] },
    { row: 'a string instead of a list', conditions: 'pointer: coarse' },
  ])('rejects $row in the schema and in the reader', ({ conditions }) => {
    expect(validate(valid(conditions))).toBe(false);
    expect(typeof parseRuleClaims(valid(conditions).rules, 'rules')).toBe('string');
  });

  test('the reader names an unknown key', () => {
    expect(parseRuleClaims(valid(['viewport: 375']).rules, 'rules')).toContain('unknown key');
  });

  test('a package claim takes conditions too', () => {
    const packageValidate = new Ajv({ allErrors: true, strict: true }).compile(
      buildRulesMetaSchema(),
    );
    const claim = { subject: 'floor', ...defaultClaim, conditions: ['pointer: coarse'] };
    expect(packageValidate({ $schema: 'x', rules: [claim] })).toBe(true);
    expect(
      packageValidate({ $schema: 'x', rules: [{ ...claim, conditions: ['zoom: 200'] }] }),
    ).toBe(false);
  });
});

describe('a claim may depart from a rule on purpose (departs)', () => {
  const validate = new Ajv({ allErrors: true, strict: true }).compile(buildComponentMetaSchema());
  const departure = { id: 'UI-264', handling: 'departs', note: 'A quiet edge.', decision: 'x-1' };

  test('accepts a departure naming a settled decision or a COR issue', () => {
    for (const decision of ['dark-control-edges-3to1-structural-quiet', 'COR-2440']) {
      const rules = [{ ...departure, decision }];
      expect(validate({ ...component, rules })).toBe(true);
      expect(parseRuleClaims(rules, 'rules') as unknown).toEqual(rules);
    }
  });

  test.each([
    { row: 'no decision', claim: { id: 'UI-264', handling: 'departs', note: 'x' } },
    { row: 'a test', claim: { ...departure, test: 'fixture.test.ts' } },
    {
      row: 'a decision that is not an id or a COR issue',
      claim: { ...departure, decision: 'A b' },
    },
    { row: 'a decision on a default claim', claim: { ...defaultClaim, decision: 'x-1' } },
    {
      row: 'a decision on a caller claim',
      claim: { id: 'UI-264', handling: 'caller', note: 'x', decision: 'x-1' },
    },
  ])('rejects a departure or claim with $row', ({ claim }) => {
    expect(validate({ ...component, rules: [claim] })).toBe(false);
    expect(typeof parseRuleClaims([claim], 'rules')).toBe('string');
  });

  test('a decision the ledger does not hold fails the check, naming it', () => {
    const root = fixtureDirectory();
    const directory = join(root, 'fixture');
    mkdirSync(directory, { recursive: true });
    mkdirSync(join(root, 'components'));
    const entry = {
      id: 'a-settled-decision',
      decision: 'Settled.',
      kind: 'owner',
      source: 'COR-1',
      decidedAt: '2026-12-17',
      subject: 'Button',
    };
    writeFileSync(
      join(root, 'components/ui.decisions.json'),
      JSON.stringify({ version: 1, decisions: [entry] }),
    );
    const write = (decision: string) =>
      writeFileSync(
        join(directory, 'fixture.meta.json'),
        JSON.stringify({ ...component, rules: [{ ...departure, decision }] }),
      );
    write('not-in-the-ledger');
    const missing = readComponentMeta(directory, 'fixture', root);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.reason).toContain('not-in-the-ledger');
    write('a-settled-decision');
    expect(readComponentMeta(directory, 'fixture', root).ok).toBe(true);
    write('COR-2440');
    expect(readComponentMeta(directory, 'fixture', root).ok).toBe(true);
  });
});

describe('the pinned Loupe index', () => {
  test('records the Loupe version it came from and a rule list with unique, ordered IDs', () => {
    expect(LOUPE_RULES_VERSION).toMatch(/^\d+\.\d+\.\d+$/u);
    const ids = loupeRuleIds();
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(ids.toSorted());
    for (const id of ids) expect(id).toMatch(/^UI-\d{3}$/u);
  });

  test('a rule ID the index lacks fails the check, naming the file and the ID', () => {
    const result = parseComponentMeta(
      { ...component, rules: [{ ...defaultClaim, id: absentRule }] },
      'fixture',
      '/components/fixture/fixture.meta.json',
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.file).toBe('/components/fixture/fixture.meta.json');
    expect(result.error.reason).toContain(absentRule);
    expect(result.error.reason).toContain(LOUPE_RULES_VERSION);
  });

  test('a package claim on a rule the index lacks fails the same way', () => {
    const root = fixtureDirectory();
    writeFileSync(
      join(root, PACKAGE_RULES_FILE),
      JSON.stringify({
        $schema: 'x',
        rules: [{ subject: 'formatDate', ...defaultClaim, id: absentRule }],
      }),
    );
    const read = readPackageRules(root, root);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.file).toBe(join(root, PACKAGE_RULES_FILE));
    expect(read.reason).toContain(absentRule);
  });
});

describe('a claim that Cinder handles a rule must cite a test that exists', () => {
  function componentIn(root: string, rules: unknown): string {
    const directory = join(root, 'fixture');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'fixture.meta.json'), JSON.stringify({ ...component, rules }));
    return directory;
  }

  test('fails a default claim whose test file is missing, and passes it once the file exists', () => {
    const root = fixtureDirectory();
    const directory = componentIn(root, [defaultClaim]);
    const missing = readComponentMeta(directory, 'fixture', root);
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error.file).toBe(join(directory, 'fixture.meta.json'));
    expect(missing.error.reason).toContain('fixture.test.ts');
    writeFileSync(join(root, 'fixture.test.ts'), '');
    expect(readComponentMeta(directory, 'fixture', root).ok).toBe(true);
  });

  test('fails an option claim whose test file is missing', () => {
    const root = fixtureDirectory();
    const directory = componentIn(root, [{ ...defaultClaim, handling: 'option', option: 'wrap' }]);
    expect(readComponentMeta(directory, 'fixture', root).ok).toBe(false);
  });

  test('a caller claim needs no test, and a test it does cite must exist too', () => {
    const root = fixtureDirectory();
    const bare = componentIn(root, [{ id: 'UI-002', handling: 'caller', note: 'The page must.' }]);
    expect(readComponentMeta(bare, 'fixture', root).ok).toBe(true);
    const cited = componentIn(root, [
      { id: 'UI-002', handling: 'caller', note: 'The page must.', test: 'missing.test.ts' },
    ]);
    expect(readComponentMeta(cited, 'fixture', root).ok).toBe(false);
  });

  test('a test path may not leave the repository', () => {
    for (const test of ['/etc/hosts', '../outside.test.ts']) {
      expect(parseRuleClaims([{ ...defaultClaim, test }], 'rules')).toEqual(expect.any(String));
    }
  });

  test('fails a package claim whose test is missing, in any workspace', () => {
    const root = fixtureDirectory();
    writeFileSync(
      join(root, PACKAGE_RULES_FILE),
      JSON.stringify({
        $schema: 'x',
        rules: [{ subject: 'formatDate', ...defaultClaim, test: 'other/workspace/x.test.ts' }],
      }),
    );
    expect(readPackageRules(root, root).ok).toBe(false);
    mkdirSync(join(root, 'other/workspace'), { recursive: true });
    writeFileSync(join(root, 'other/workspace/x.test.ts'), '');
    expect(readPackageRules(root, root).ok).toBe(true);
  });
});

describe('the seed claims', () => {
  const componentClaims = COMPONENT_PACKAGE_ROOTS.flatMap((root) =>
    readPackageMeta(root, REPOSITORY_ROOT).metadata.flatMap((meta) =>
      (meta.rules ?? []).map((claim) => ({ owner: meta.id, claim })),
    ),
  );
  const packageClaims = ['core', ...VENDORED_WORKSPACES].flatMap((name) => {
    const read = readPackageRules(join(REPOSITORY_ROOT, 'components', name), REPOSITORY_ROOT);
    return read.ok ? read.claims.map((claim) => ({ owner: claim.subject, claim })) : [];
  });

  test('every claim in the repository reads, with a rule in the index and a test that exists', () => {
    for (const root of COMPONENT_PACKAGE_ROOTS) {
      expect(readPackageMeta(root, REPOSITORY_ROOT).errors).toEqual([]);
    }
    for (const name of ['core', ...VENDORED_WORKSPACES]) {
      const read = readPackageRules(join(REPOSITORY_ROOT, 'components', name), REPOSITORY_ROOT);
      expect(read.ok).toBe(true);
    }
  });

  test.each(['UI-279', 'UI-206', 'UI-002', 'UI-061', 'UI-223', 'UI-125', 'UI-052'])(
    '%s has at least one claim',
    (id) => {
      expect([...componentClaims, ...packageClaims].some(({ claim }) => claim.id === id)).toBe(
        true,
      );
    },
  );
});
