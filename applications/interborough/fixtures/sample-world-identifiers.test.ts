/** COR-2952 — the ids the sample world mints come from its story, not from chance. */
import { expect, test } from 'bun:test';

import { createSampleWorldIdentifiers } from './sample-world-identifiers.ts';

test('the same story mints the same ids, each one unique', () => {
  const mint = () => {
    let step = 'Oct 23: starting its host';
    const { identifiers, generateWorkflowId } = createSampleWorldIdentifiers(() => step);
    const minted = [identifiers.next('agent-run'), identifiers.next('agent-run')];
    minted.push(generateWorkflowId(), generateWorkflowId());
    step = 'Oct 23';
    minted.push(identifiers.next('agent-run'), generateWorkflowId());
    return minted;
  };
  const first = mint();
  expect(mint()).toEqual(first);
  expect(new Set(first).size).toBe(first.length);
  expect(first[0]).toBe('oct-23-starting-its-host-agent-run-1');
});

test('a step added to the story moves no other step ids', () => {
  const idsOf = (steps: readonly string[]) => {
    let step = '';
    const { identifiers } = createSampleWorldIdentifiers(() => step);
    return Object.fromEntries(
      steps.map((name) => {
        step = name;
        return [name, identifiers.next('schedule')];
      }),
    );
  };
  const before = idsOf(['Oct 21', 'Oct 24']);
  const after = idsOf(['Oct 21', 'Oct 23', 'Oct 24']);
  expect(after['Oct 21']).toBe(before['Oct 21']);
  expect(after['Oct 24']).toBe(before['Oct 24']);
});

test('a lease, a process or a conflict stays random, so two processes never share one', () => {
  const { identifiers } = createSampleWorldIdentifiers(() => 'Oct 21');
  for (const kind of ['bureau-process', 'audit-prune-lease', 'command-ledger-conflict']) {
    expect(identifiers.next(kind)).not.toBe(identifiers.next(kind));
  }
});
