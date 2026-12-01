import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  applyDeliveryReceipt,
  designDeliveryEntry,
  designDeliveryReport,
  parseCandidates,
  renderDesignDeliveryReport,
  type Git,
} from './design-delivery.ts';
import { designStagingPath, designVerdictPath } from './design-verdict.ts';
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

/**
 * A repository whose `main` holds `reachable` commits, whose commits have the given trees, and
 * whose merge of a head onto a commit's first parent gives `merged["<commit>:<head>"]`.
 */
function repository(
  reachable: string[],
  trees: Record<string, string>,
  merged: Record<string, string> = {},
): Git {
  return (args) => {
    if (args[0] === 'merge-base')
      return { code: reachable.includes(args[2] ?? '') ? 0 : 1, stdout: '', stderr: '' };
    if (args[0] === 'merge-tree') {
      const parent = (args.at(-2) ?? '').replace('^1', '');
      const tree = merged[`${parent}:${args.at(-1)}`];
      return tree === undefined
        ? { code: 1, stdout: '', stderr: '' }
        : { code: 0, stdout: `${tree}\n`, stderr: '' };
    }
    const commit = (args[1] ?? '').replace('^{tree}', '');
    const tree = trees[commit];
    return tree === undefined
      ? { code: 128, stdout: '', stderr: 'bad object' }
      : { code: 0, stdout: `${tree}\n`, stderr: '' };
  };
}

const candidate = { ticket: 'COR-1', head: HEAD };
/** `main` holds SQUASH, whose tree is what merging HEAD onto its parent gives. */
const squashed = () => repository([SQUASH], { [SQUASH]: TREE }, { [`${SQUASH}:${HEAD}`]: TREE });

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

  test('a head whose design evidence is still being published is not approved, and neither is it shipped', () => {
    withState((state) => {
      approve(state, HEAD);
      // `design-verdict.ts record` leaves this fence while it publishes rows and comparison.
      mkdirSync(designStagingPath(state, HEAD), { recursive: true });
      const entry = designDeliveryEntry(state, candidate);
      expect(entry.status).toBe('not-approved');
      expect(entry.problems).toEqual(['design evidence is being published for the head']);
      expect(() =>
        applyDeliveryReceipt({
          stateDirectory: state,
          candidate,
          receipt: { mergeCommit: SQUASH },
          git: squashed(),
        }),
      ).toThrow('being published');
    });
  });

  test('a squash merge on main ships the candidate, recording the main revision', () => {
    withState((state) => {
      approve(state, HEAD);
      const entry = applyDeliveryReceipt({
        stateDirectory: state,
        candidate,
        receipt: { mergeCommit: SQUASH },
        git: squashed(),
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
      const refused = (mergeCommit: string, git: Git) => () =>
        applyDeliveryReceipt({ stateDirectory: state, candidate, receipt: { mergeCommit }, git });
      // The squash was built from another head (the branch moved after approval): stale.
      expect(
        refused(
          SQUASH,
          repository([SQUASH], { [SQUASH]: TREE }, { [`${SQUASH}:${NEIGHBOUR}`]: TREE }),
        ),
      ).toThrow('stale or the revision is unrelated');
      expect(refused(SQUASH, repository([], { [SQUASH]: TREE }))).toThrow('not reachable');
      // An unrelated commit on main: reachable, but not this candidate's merge.
      expect(
        refused(
          OTHER,
          repository([OTHER], { [OTHER]: 'f'.repeat(40) }, { [`${OTHER}:${HEAD}`]: TREE }),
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
          receipt: { mergeCommit: SQUASH },
          git: squashed(),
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
        receipt: { mergeCommit: SQUASH },
        git: squashed(),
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

  test('the candidates list names ticket, full head and an optional blocker, and refuses anything else', () => {
    const list = `COR-1 | ${HEAD}\nCOR-2 | ${NEIGHBOUR} | waits on COR-9\n`;
    expect(parseCandidates(list)).toEqual([
      { ticket: 'COR-1', head: HEAD },
      { ticket: 'COR-2', head: NEIGHBOUR, blocker: 'waits on COR-9' },
    ]);
    expect(() => parseCandidates('not a candidate')).toThrow(UsageError);
    expect(() => parseCandidates('COR-1 | abc123')).toThrow(UsageError);
  });
});
