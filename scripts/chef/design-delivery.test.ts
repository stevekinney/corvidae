import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  applyDeliveryReceipt,
  designDeliveryEntry,
  designDeliveryReport,
  parseCandidates,
  renderDesignDeliveryReport,
  run,
  type Git,
} from './design-delivery.ts';
import { designVerdictPath } from './design-verdict.ts';
import { UsageError } from './process-runner.ts';

const HEAD = 'a'.repeat(40);
const NEIGHBOUR = 'b'.repeat(40);
const SQUASH = 'c'.repeat(40);
const TREE = 'd'.repeat(40);
const OTHER = 'e'.repeat(40);

function withState(action: (state: string) => void): void {
  const state = mkdtempSync(join(tmpdir(), 'design-delivery-'));
  try {
    action(state);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
}

function approve(state: string, head: string, rows = 'screen-1 | matches | '): void {
  const path = designVerdictPath(state, head);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${rows}\n`);
}

/** A repository whose `main` holds `reachable` commits and whose commits have the given trees. */
function repository(reachable: string[], trees: Record<string, string>): Git {
  return (args) => {
    if (args[0] === 'merge-base')
      return { code: reachable.includes(args[2] ?? '') ? 0 : 1, stdout: '', stderr: '' };
    const commit = (args[1] ?? '').replace('^{tree}', '');
    const tree = trees[commit];
    return tree === undefined
      ? { code: 128, stdout: '', stderr: 'bad object' }
      : { code: 0, stdout: `${tree}\n`, stderr: '' };
  };
}

const candidate = { ticket: 'COR-1', head: HEAD };

describe('design delivery status (COR-2911)', () => {
  test('an approved local candidate is ready for delivery and not shipped; an unapproved one is neither', () => {
    withState((state) => {
      approve(state, HEAD);
      expect(designDeliveryEntry(state, candidate)).toMatchObject({
        status: 'ready-for-delivery',
        head: HEAD,
        ticket: 'COR-1',
      });
      expect(designDeliveryEntry(state, candidate).mainRevision).toBeUndefined();
      approve(state, NEIGHBOUR, 'screen-1 | drifted | spacing differs');
      expect(designDeliveryEntry(state, { ticket: 'COR-2', head: NEIGHBOUR })).toMatchObject({
        status: 'not-approved',
      });
      expect(designDeliveryEntry(state, { ticket: 'COR-3', head: OTHER }).problems[0]).toContain(
        'no design verdict',
      );
    });
  });

  test('a squash merge on main ships the candidate, recording the main revision', () => {
    withState((state) => {
      approve(state, HEAD);
      const entry = applyDeliveryReceipt({
        stateDirectory: state,
        candidate,
        receipt: { head: HEAD, mergeCommit: SQUASH, tree: TREE },
        git: repository([SQUASH], { [SQUASH]: TREE }),
      });
      expect(entry).toMatchObject({ status: 'shipped', mainRevision: SQUASH });
      expect(designDeliveryEntry(state, candidate)).toMatchObject({
        status: 'shipped',
        mainRevision: SQUASH,
      });
    });
  });

  test('a stale candidate, an unreachable commit and an unrelated main revision are refused and record nothing', () => {
    withState((state) => {
      approve(state, HEAD);
      const refused =
        (receipt: { head: string; mergeCommit: string; tree: string }, git: Git) => () =>
          applyDeliveryReceipt({ stateDirectory: state, candidate, receipt, git });
      expect(
        refused(
          { head: NEIGHBOUR, mergeCommit: SQUASH, tree: TREE },
          repository([SQUASH], { [SQUASH]: TREE }),
        ),
      ).toThrow('stale candidate');
      expect(
        refused(
          { head: HEAD, mergeCommit: SQUASH, tree: TREE },
          repository([], { [SQUASH]: TREE }),
        ),
      ).toThrow('not reachable');
      expect(
        refused(
          { head: HEAD, mergeCommit: OTHER, tree: TREE },
          repository([OTHER], { [OTHER]: 'f'.repeat(40) }),
        ),
      ).toThrow('does not correspond to the approved change');
      expect(designDeliveryEntry(state, candidate).status).toBe('ready-for-delivery');
    });
  });

  test('an unapproved head cannot be shipped', () => {
    withState((state) => {
      approve(state, HEAD, 'screen-1 | unverified | not captured');
      expect(() =>
        applyDeliveryReceipt({
          stateDirectory: state,
          candidate,
          receipt: { head: HEAD, mergeCommit: SQUASH, tree: TREE },
          git: repository([SQUASH], { [SQUASH]: TREE }),
        }),
      ).toThrow(UsageError);
    });
  });

  test('the report lists a ready neighbour with ticket, head and blocker beside completed delivery', () => {
    withState((state) => {
      approve(state, HEAD);
      approve(state, NEIGHBOUR);
      applyDeliveryReceipt({
        stateDirectory: state,
        candidate,
        receipt: { head: HEAD, mergeCommit: SQUASH, tree: TREE },
        git: repository([SQUASH], { [SQUASH]: TREE }),
      });
      const report = designDeliveryReport(state, [
        candidate,
        { ticket: 'COR-2', head: NEIGHBOUR, blocker: 'waits on COR-9' },
      ]);
      expect(report.shipped.map((entry) => entry.ticket)).toEqual(['COR-1']);
      expect(report.ready).toMatchObject([
        { ticket: 'COR-2', head: NEIGHBOUR, blocker: 'waits on COR-9' },
      ]);
      const text = renderDesignDeliveryReport(report);
      expect(text).toContain(`COR-1: ${HEAD} delivered as ${SQUASH}`);
      expect(text).toContain(`COR-2: ${NEIGHBOUR} blocked: waits on COR-9`);
    });
  });

  test('the report command lists the candidates file as JSON and refuses a malformed list or a missing option', () => {
    withState((state) => {
      approve(state, HEAD);
      const file = join(state, 'candidates.txt');
      writeFileSync(file, `COR-1 | ${HEAD}\nCOR-2 | ${NEIGHBOUR} | waits on COR-9\n`);
      expect(parseCandidates(readFileSync(file, 'utf8'))).toHaveLength(2);
      const report = run(['report', '--candidates', file, '--state-directory', state, '--json']);
      expect(JSON.parse(report.output).ready).toHaveLength(1);
      expect(() => run(['report', '--state-directory', state])).toThrow(UsageError);
      expect(() => parseCandidates('not a candidate')).toThrow(UsageError);
    });
  });
});
