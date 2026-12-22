import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  componentKnowledge,
  DECISION_COMPONENTS,
  decisionKnowledge,
  DECISIONS_LEDGER,
} from './component-packages.ts';
import {
  DECISION_KINDS,
  DecisionKnowledge,
  decisionMappingProblems,
  decisionsLedgerSchema,
  describeDecision,
} from './decision-knowledge.ts';
import { createKnowledgeHandler } from './mcp-endpoint.ts';
import type { KnowledgeHost } from './operations.ts';
import { TokenKnowledge } from './token-knowledge.ts';
import { readDecisionSource } from './write-knowledge-assets.ts';

const REPOSITORY_ROOT = join(import.meta.dir, '../../../..');
/** The ledger as the audit's flow keeps it: the file, not the export a build copied from it. */
const ledgerFile: unknown = JSON.parse(
  readFileSync(join(REPOSITORY_ROOT, 'components/ui.decisions.json'), 'utf8'),
);
const ledger = decisionsLedgerSchema.parse(ledgerFile);
const rawDecisions = (ledgerFile as { decisions: Record<string, unknown>[] }).decisions;
const componentIds = new Set(componentKnowledge().components.map((component) => component.id));

describe('the settled decisions Cinder publishes', () => {
  test('a fresh build consumer reads the saved ledger without metadata generation', () => {
    const scratch = join(REPOSITORY_ROOT, 'tmp/chef/cinder-g');
    mkdirSync(scratch, { recursive: true });
    const root = mkdtempSync(join(scratch, 'decisions-'));
    try {
      mkdirSync(join(root, 'components'));
      const path = join(root, 'components/ui.decisions.json');
      const original = ledger.decisions[0]!;
      writeFileSync(
        path,
        JSON.stringify({ version: 1, decisions: [{ ...original, decision: 'Before' }] }),
      );
      const first = new DecisionKnowledge(readDecisionSource(root), {});
      writeFileSync(
        path,
        JSON.stringify({ version: 1, decisions: [{ ...original, decision: 'After' }] }),
      );
      const second = new DecisionKnowledge(readDecisionSource(root), {});
      expect(first.all()[0]?.decision).toBe('Before');
      expect(second.all()[0]?.decision).toBe('After');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('are the ledger of this repository, as the export carries it', () => {
    expect(DECISIONS_LEDGER).toEqual(ledgerFile);
  });

  test('map every ledger entry to its components, and every row to an entry and to components that exist', () => {
    expect(decisionMappingProblems(ledger, DECISION_COMPONENTS, componentIds)).toEqual([]);
  });

  test('fail the mapping for an entry with no row, a row for an unknown decision, and an unknown component', () => {
    const withoutRow = Object.fromEntries(
      Object.entries(DECISION_COMPONENTS).filter(
        ([id]) => id !== 'page-header-create-primary-plus',
      ),
    );
    expect(decisionMappingProblems(ledger, withoutRow, componentIds)).toEqual([
      'the decision "page-header-create-primary-plus" has no row in decision-components.json',
    ]);
    expect(
      decisionMappingProblems(
        ledger,
        { ...DECISION_COMPONENTS, 'not-in-the-ledger': [] },
        componentIds,
      ),
    ).toEqual([
      'decision-components.json names "not-in-the-ledger", which the ledger does not hold',
    ]);
    expect(
      decisionMappingProblems(
        ledger,
        { ...DECISION_COMPONENTS, 'page-header-create-primary-plus': ['page-header', 'no-such'] },
        componentIds,
      ),
    ).toEqual([
      'the row for "page-header-create-primary-plus" names "no-such", which is no component',
    ]);
  });

  test('use the kinds Loupe allows', () => {
    const allowed: readonly string[] = DECISION_KINDS;
    for (const decision of ledger.decisions) expect(allowed).toContain(decision.kind);
  });
});

describe('DecisionKnowledge', () => {
  const entry = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    decision: `Settled ${id}.`,
    kind: 'owner',
    source: 'COR-1',
    decidedAt: '2026-12-17',
    subject: id,
    ...overrides,
  });
  const knowledge = new DecisionKnowledge(
    {
      version: 1,
      decisions: [
        entry('on-button', { rules: ['UI-052'], conditions: ['pointer: coarse'] }),
        entry('on-tile', { kind: 'reviewed', rules: ['UI-052', 'ui-264'] }),
        entry('everywhere', { kind: 'design' }),
      ],
    },
    { 'on-button': ['button'], 'on-tile': ['tile', 'button'], everywhere: [] },
  );

  test('lists a component’s decisions in the ledger’s order, and none for one nothing concerns', () => {
    expect(knowledge.forComponent('button').map((decision) => decision.id)).toEqual([
      'on-button',
      'on-tile',
    ]);
    expect(knowledge.forComponent('tile').map((decision) => decision.id)).toEqual(['on-tile']);
    expect(knowledge.forComponent('card')).toEqual([]);
  });

  test('matches a rule the way Loupe does, without regard to case', () => {
    expect(knowledge.forRule('UI-264').map((decision) => decision.id)).toEqual(['on-tile']);
    expect(knowledge.forRule('ui-052').map((decision) => decision.id)).toEqual([
      'on-button',
      'on-tile',
    ]);
    expect(knowledge.forRule('UI-001')).toEqual([]);
  });

  test('filters by kind, and lists every decision with none', () => {
    expect(knowledge.all()).toHaveLength(3);
    expect(knowledge.all('design').map((decision) => decision.id)).toEqual(['everywhere']);
  });

  test('serves every field of a decision unchanged, meta and a field not yet known included', () => {
    const served = describeDecision(knowledge.all()[0]!);
    expect(served).toEqual(
      entry('on-button', { rules: ['UI-052'], conditions: ['pointer: coarse'] }),
    );
    const extra = entry('a', { meta: { rows: [1] }, futureField: 'x' });
    const withExtras = new DecisionKnowledge({ version: 1, decisions: [extra] }, { a: [] });
    expect(describeDecision(withExtras.all()[0]!)).toEqual(extra);
  });
});

describe('the decisions the tools serve, on the real ledger', () => {
  const host: KnowledgeHost = {
    knowledge: componentKnowledge(),
    decisions: decisionKnowledge(),
    readAsset: async () => ({ props: {}, variables: [], tokensRead: [] }),
    guidanceIndex: async () => [],
    guidanceTopic: async () => {
      throw new Error('no topic');
    },
    tokens: async () => new TokenKnowledge({ namespaces: ['x'], tokens: [] }),
    publishedVersions: async () => new Map([['@lostgradient/cinder', '1.0.0']]),
  };
  const handler = createKnowledgeHandler(host);
  async function call(name: string, args: Record<string, unknown>): Promise<any> {
    const response = await handler(
      new Request('https://cinder.test/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      }),
    );
    const body = await response.text();
    const data = body.split('\n').find((line) => line.startsWith('data: '));
    return JSON.parse(data === undefined ? body : data.slice('data: '.length)).result;
  }

  test('get_component page-header returns its two decisions', async () => {
    const result = await call('get_component', { id: 'page-header' });
    expect(result.isError).toBeFalsy();
    expect(
      result.structuredContent.decisions.map((decision: { id: string }) => decision.id),
    ).toEqual(['page-header-phone-title-full-row', 'page-header-create-primary-plus']);
  });

  test('get_component carries a decision with every field the ledger holds, unchanged', async () => {
    const result = await call('get_component', { id: 'page-header' });
    for (const served of result.structuredContent.decisions) {
      // Against the file's own entry, so a field dropped on the way out, `meta` included, fails.
      const written = rawDecisions.find((decision) => decision['id'] === served.id)!;
      expect(served).toEqual(written);
      expect(Object.keys(served).toSorted()).toEqual(Object.keys(written).toSorted());
      for (const field of ['id', 'decision', 'kind', 'source', 'decidedAt', 'conditions']) {
        if (Object.hasOwn(written, field))
          expect(served[field]).toEqual(Reflect.get(written, field));
      }
    }
    // A component no decision concerns has an empty list, which says nothing either way.
    const card = await call('get_component', { id: 'button' });
    expect(card.structuredContent.decisions).toEqual([]);
  });

  test('list_decisions lists every decision, with the components each concerns, and filters by kind', async () => {
    const all = await call('list_decisions', {});
    expect(all.structuredContent.total).toBe(ledger.decisions.length);
    expect(all.structuredContent.package).toBe('@lostgradient/cinder');
    const cross = all.structuredContent.decisions.filter(
      (decision: { components: string[] }) => decision.components.length === 0,
    );
    expect(cross.map((decision: { id: string }) => decision.id)).toEqual(
      expect.arrayContaining([
        'no-middle-dot-or-comma-separators',
        'disabled-never-fades-with-opacity',
      ]),
    );
    for (const kind of DECISION_KINDS) {
      const filtered = await call('list_decisions', { kind });
      const expected = ledger.decisions.filter((decision) => decision.kind === kind);
      expect(
        filtered.structuredContent.decisions.map((decision: { id: string }) => decision.id),
      ).toEqual(expected.map((decision) => decision.id));
      expect(filtered.structuredContent.total).toBe(expected.length);
    }
  });

  test('list_decisions refuses a kind Loupe does not have', async () => {
    const result = await call('list_decisions', { kind: 'whim' });
    expect(result.isError).toBe(true);
  });
});
