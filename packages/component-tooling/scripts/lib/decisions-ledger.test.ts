import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { DECISION_KINDS, parseDecisionsLedger, readDecisionsLedger } from './decisions-ledger.ts';

const repositoryRoot = join(import.meta.dir, '../../../..');

const entry = {
  id: 'a-decision',
  decision: 'Something the owner settled.',
  kind: 'owner',
  source: 'COR-1',
  decidedAt: '2026-12-17',
  subject: 'Button',
};

function ledgerOf(...decisions: unknown[]): unknown {
  return { version: 1, decisions };
}

describe('the settled-decisions ledger', () => {
  test('components/ui.decisions.json holds sound, uniquely identified entries', () => {
    const ledger = readDecisionsLedger(repositoryRoot);
    expect(ledger.decisions.length).toBeGreaterThan(0);
    const ids = ledger.decisions.map((decision) => decision.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const decision of ledger.decisions) {
      expect(DECISION_KINDS).toContain(decision.kind);
    }
  });

  test('accepts an entry with every field the MCP reads', () => {
    const parsed = parseDecisionsLedger(
      ledgerOf({ ...entry, rules: ['UI-125'], conditions: ['theme: dark'] }),
    );
    expect(typeof parsed).toBe('object');
  });

  test.each(['id', 'decision', 'kind', 'source', 'subject', 'decidedAt'])(
    'fails when an entry lacks %s',
    (field) => {
      const { [field]: _removed, ...rest } = entry as Record<string, unknown>;
      const parsed = parseDecisionsLedger(ledgerOf(rest));
      expect(parsed).toContain(`.${field}`);
    },
  );

  test('fails on a kind the schema does not allow', () => {
    expect(parseDecisionsLedger(ledgerOf({ ...entry, kind: 'whim' }))).toContain('.kind');
  });

  test('fails on a duplicate id and names it', () => {
    const parsed = parseDecisionsLedger(ledgerOf(entry, { ...entry }));
    expect(parsed).toContain('"a-decision" is a duplicate');
  });

  test('fails on an empty conditions list or a blank rule', () => {
    expect(parseDecisionsLedger(ledgerOf({ ...entry, conditions: [] }))).toContain('.conditions');
    expect(parseDecisionsLedger(ledgerOf({ ...entry, rules: [' '] }))).toContain('.rules');
  });

  test('fails on a ledger that is not version 1 with decisions', () => {
    expect(parseDecisionsLedger({ version: 2, decisions: [entry] })).toContain('version');
    expect(parseDecisionsLedger({ version: 1, decisions: [] })).toContain('decisions');
  });
});
