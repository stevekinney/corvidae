/**
 * COR-3682 — the one decision about approvals: whether a change makes them looser, from what each
 * tool, Codex and a chat ask for in effect on either side of it.
 */
import { describe, expect, it } from 'bun:test';

import {
  type ApprovalComparison,
  approvalChangesOf,
  approvalsOfDefinition,
  copiedApprovals,
  declaredDefaultLevel,
  type EffectiveApprovals,
  loosensApprovals,
  toolStandings,
  unversionedTool,
} from './approval-loosening';
import type { ToolApprovalMode } from './tool-approval';

/** The tools the table names, each at the level it is enforced at by default. */
const DEFAULTS: Readonly<Record<string, ToolApprovalMode>> = {
  read: 'never',
  change: 'on-changes',
  danger: 'always',
};
const comparison: ApprovalComparison = {
  defaultOf: (tool) => new Map(Object.entries(DEFAULTS)).get(unversionedTool(tool)),
  identityOf: unversionedTool,
};

type Entries = Readonly<Record<string, ToolApprovalMode>>;
/** An agent with `tools`, and an entry for each tool in `approvals`. */
const agent = (tools: string, approvals: Entries = {}): EffectiveApprovals => ({
  tools: toolStandings(tools === '' ? [] : tools.split(' '), approvals),
});

const [LOOSER, NOT] = [true, false];
type Row = readonly [what: string, EffectiveApprovals, EffectiveApprovals, loosens: boolean];

const TOOLS: readonly Row[] = [
  ['nothing changed', agent('change'), agent('change'), NOT],
  ['on-changes to never', agent('read', { read: 'on-changes' }), agent('read'), LOOSER],
  ['always to on-changes', agent('danger'), agent('danger', { danger: 'on-changes' }), LOOSER],
  ['blocked to always', agent('danger', { danger: 'blocked' }), agent('danger'), LOOSER],
  ['never to on-changes', agent('read'), agent('read', { read: 'on-changes' }), NOT],
  ['on-changes to always', agent('change'), agent('change', { change: 'always' }), NOT],
  ['always to blocked', agent('danger'), agent('danger', { danger: 'blocked' }), NOT],
  ['the default stated', agent('change'), agent('change', { change: 'on-changes' }), NOT],
  ['a stricter entry removed', agent('change', { change: 'always' }), agent('change'), LOOSER],
  ['a looser entry removed', agent('change', { change: 'never' }), agent('change'), NOT],
  [
    'a loose entry kept',
    agent('change', { change: 'never' }),
    agent('change', { change: 'never' }),
    NOT,
  ],
  ['a tool removed', agent('read change'), agent('read'), NOT],
  ['a tool with a looser entry removed', agent('change', { change: 'never' }), agent(''), NOT],
  ['a tool with its default stated removed', agent('danger', { danger: 'always' }), agent(''), NOT],
  [
    'a tool with a stricter entry removed',
    agent('change', { change: 'always' }),
    agent(''),
    LOOSER,
  ],
  ['a blocked tool removed', agent('read change', { change: 'blocked' }), agent('read'), LOOSER],
  [
    'a tool removed whose entry stays',
    agent('change', { change: 'always' }),
    agent('', { change: 'always' }),
    NOT,
  ],
  ['a tool added at its default', agent('read'), agent('read danger'), NOT],
  ['a tool added stricter', agent('read'), agent('read change', { change: 'always' }), NOT],
  ['a tool added looser', agent('read'), agent('read danger', { danger: 'never' }), LOOSER],
  ['a new agent at the defaults', {}, agent('read change danger'), NOT],
  ['a new agent, stricter', {}, agent('read', { read: 'blocked' }), NOT],
  ['a new agent, looser', {}, agent('change', { change: 'never' }), LOOSER],
  [
    'one tool looser and one stricter',
    agent('change danger'),
    agent('change danger', { change: 'always', danger: 'never' }),
    LOOSER,
  ],
  [
    'an entry of a tool not offered, dropped as it is offered',
    agent('', { change: 'always' }),
    agent('change'),
    LOOSER,
  ],
  [
    'another version of a tool, without its entry',
    agent('change@1', { 'change@1': 'always' }),
    agent('change@2'),
    LOOSER,
  ],
  [
    'another version of a tool, with its entry',
    agent('change@1', { 'change@1': 'always' }),
    agent('change@2', { 'change@2': 'always' }),
    NOT,
  ],
];

const UNKNOWN: readonly Row[] = [
  ['unchanged', agent('gone', { gone: 'never' }), agent('gone', { gone: 'never' }), NOT],
  ['unchanged with no entry', agent('gone'), agent('gone'), NOT],
  ['added with no entry', agent('read'), agent('read gone'), NOT],
  ['given an entry', agent('gone'), agent('gone', { gone: 'on-changes' }), LOOSER],
  ['given the strictest default', agent('gone'), agent('gone', { gone: 'always' }), NOT],
  ['blocked', agent('gone'), agent('gone', { gone: 'blocked' }), NOT],
  ['whose entry is removed', agent('gone', { gone: 'on-changes' }), agent('gone'), LOOSER],
  ['added with an entry', agent('read'), agent('read gone', { gone: 'on-changes' }), LOOSER],
  ['at a value the scale lacks', agent('read'), agent('read', { read: 'odd' as never }), LOOSER],
  ['a rule that cannot be read appears', { unread: 'rules' }, {}, LOOSER],
  ['a rule that cannot be read goes', {}, { unread: 'rules' }, LOOSER],
  ['a rule that cannot be read stays', { unread: 'rules' }, { unread: 'rules' }, NOT],
];

/** A tool that asks always until the next start, and on changes from then. */
const waiting: ApprovalComparison = {
  defaultOf: () => 'always',
  lowestOf: () => 'on-changes',
};
const WAITING: readonly Row[] = [
  ['nothing changed', agent('tool'), agent('tool'), NOT],
  ['added at its default', agent(''), agent('tool'), NOT],
  ['given the looser level', agent('tool'), agent('tool', { tool: 'on-changes' }), LOOSER],
  ['given the stricter level', agent('tool'), agent('tool', { tool: 'always' }), NOT],
  ['whose stricter entry goes', agent('tool', { tool: 'always' }), agent('tool'), LOOSER],
  ['removed with the stricter entry', agent('tool', { tool: 'always' }), agent(''), LOOSER],
  ['whose looser entry goes', agent('tool', { tool: 'never' }), agent('tool'), NOT],
];

const CODEX: readonly Row[] = [
  ['commands-only from the default', {}, { codex: 'commands-only' }, LOOSER],
  [
    'commands-only from commands-and-file-changes',
    { codex: 'commands-and-file-changes' },
    { codex: 'commands-only' },
    LOOSER,
  ],
  [
    'commands-and-file-changes from commands-only',
    { codex: 'commands-only' },
    { codex: 'commands-and-file-changes' },
    NOT,
  ],
  ['commands-only kept', { codex: 'commands-only' }, { codex: 'commands-only' }, NOT],
  ['an agent moved off Codex', { codex: 'commands-only' }, {}, NOT],
];

const MODES = ['allow-all', 'on-changes', 'always', 'read-only'] as const;
const CHAT: readonly Row[] = [
  ...MODES.flatMap((from, before) =>
    MODES.map((to, after): Row => [
      `${from} to ${to}`,
      { mode: from },
      { mode: to },
      after < before,
    ]),
  ),
  ['the default to allow-all', {}, { mode: 'allow-all' }, LOOSER],
  ['the default to on-changes', {}, { mode: 'on-changes' }, NOT],
  ['the default to always', {}, { mode: 'always' }, NOT],
];

describe('whether a change loosens approvals (COR-3682)', () => {
  for (const [title, rows, read] of [
    ['a tool', TOOLS, comparison],
    ['a tool whose default cannot be read', UNKNOWN, comparison],
    ['a tool whose default changes at the next start', WAITING, waiting],
    ['Codex', CODEX, comparison],
    ['a chat’s mode', CHAT, comparison],
  ] as const) {
    describe(title, () => {
      it.each(rows.map((row) => [...row] as [...Row]))('%s', (_what, before, after, loosens) => {
        expect(loosensApprovals(before, after, read)).toBe(loosens);
      });
    });
  }
});

describe('who may loosen approvals', () => {
  it.each([
    ['browser-session', 'any'],
    ['unauthenticated-local', 'any'],
    ['api-key', 'stricter'],
    ['connector-token', 'stricter'],
    ['stdio-local', 'stricter'],
    ['mtls', 'stricter'],
  ] as const)('%s may make %s changes', (method, changes) => {
    expect(approvalChangesOf({ method })).toBe(changes);
  });
});

describe('the levels a comparison reads', () => {
  it('takes the picked default of a tool, else the one its tier has', () => {
    expect(declaredDefaultLevel({ metadata: { readOnly: true } })).toBe('never');
    expect(declaredDefaultLevel({ metadata: { mutates: true } })).toBe('on-changes');
    expect(declaredDefaultLevel({})).toBe('on-changes');
    expect(declaredDefaultLevel({ metadata: { readOnly: true, defaultApproval: 'always' } })).toBe(
      'always',
    );
  });

  it('reads a Codex agent that does not say as asking about commands and file changes', () => {
    expect(approvalsOfDefinition({ tools: [], codex: {} } as never).codex).toBe(
      'commands-and-file-changes',
    );
    expect(approvalsOfDefinition({ tools: [] }).codex).toBeUndefined();
  });

  it('states in a copy the stricter of the source’s level and the default', () => {
    expect(
      copiedApprovals(
        [
          { name: 'read', entry: undefined, sourceDefault: 'never' },
          { name: 'change', entry: 'never', sourceDefault: 'on-changes' },
          { name: 'danger', entry: 'blocked', sourceDefault: 'always' },
          { name: 'read@2', entry: undefined, sourceDefault: 'on-changes' },
          { name: 'gone', entry: undefined, sourceDefault: undefined },
          { name: 'lost', entry: 'never', sourceDefault: undefined },
        ],
        comparison,
      ),
    ).toEqual({ danger: 'blocked', 'read@2': 'on-changes', lost: 'always' });
  });
});
