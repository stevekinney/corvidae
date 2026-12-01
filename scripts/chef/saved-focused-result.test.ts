import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  beginAttempt,
  describeSavedResult,
  lookupSavedResult,
  saveCompleted,
  savedResultDirectory,
} from './saved-focused-result.ts';

const head = 'a'.repeat(40);
const other = 'b'.repeat(40);

function withRoot(action: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'saved-result-'));
  try {
    action(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('saved focused-check results', () => {
  test('a completed clean success reads as passed for its own commit only', () => {
    withRoot((root) => {
      saveCompleted(root, head, { ok: true, clean: true, code: 0, steps: [] });
      expect(lookupSavedResult(root, head).status).toBe('passed');
      expect(lookupSavedResult(root, other).status).toBe('missing');
    });
  });

  test('a different revision is never a pass, even when the file was copied under the name', () => {
    withRoot((root) => {
      saveCompleted(root, other, { ok: true, clean: true, code: 0 });
      writeFileSync(
        join(savedResultDirectory(root), `${head}.json`),
        JSON.stringify({ ok: true, clean: true, code: 0, complete: true, commit: other }),
      );
      expect(lookupSavedResult(root, head)).toEqual({ status: 'mismatch', found: other });
    });
  });

  test('a running attempt and an interrupted one never read as passed', () => {
    withRoot((root) => {
      saveCompleted(root, head, { ok: true, clean: true, code: 0 });
      beginAttempt(root, head, 4242);
      expect(lookupSavedResult(root, head, () => true)).toEqual({ status: 'running', pid: 4242 });
      expect(lookupSavedResult(root, head, () => false)).toEqual({
        status: 'interrupted',
        pid: 4242,
      });
      expect(describeSavedResult(head, { status: 'running', pid: 4242 })).toContain(
        'instead of starting another',
      );
    });
  });

  test('an interrupted attempt with no completed file reads as interrupted, never missing or passed', () => {
    withRoot((root) => {
      beginAttempt(root, head, 1);
      expect(lookupSavedResult(root, head, () => false).status).toBe('interrupted');
    });
  });

  test('a failure names its failed steps; a malformed file is unreadable', () => {
    withRoot((root) => {
      saveCompleted(root, head, {
        ok: false,
        clean: true,
        code: 1,
        steps: [
          { name: 'prettier', exitCode: 0 },
          { name: 'tests', exitCode: 1 },
          { name: 'tests:isolated', exitCode: null, hung: true },
        ],
      });
      expect(lookupSavedResult(root, head)).toMatchObject({
        status: 'failed',
        failedSteps: ['tests', 'tests:isolated'],
      });
      mkdirSync(savedResultDirectory(root), { recursive: true });
      writeFileSync(join(savedResultDirectory(root), `${other}.json`), '{not json');
      expect(lookupSavedResult(root, other).status).toBe('unreadable');
    });
  });

  test('a finished attempt does not clear the marker of an overlapping one that began after it', () => {
    withRoot((root) => {
      const first = beginAttempt(root, head, 1);
      beginAttempt(root, head, 2);
      saveCompleted(root, head, { ok: true, clean: true, code: 0 }, first);
      // The second attempt is still the one the marker names: not a pass, and interrupted if it dies.
      expect(lookupSavedResult(root, head, () => true)).toEqual({ status: 'running', pid: 2 });
      expect(lookupSavedResult(root, head, () => false)).toEqual({
        status: 'interrupted',
        pid: 2,
      });
    });
  });

  test('an attempt that completes clears its own marker', () => {
    withRoot((root) => {
      const only = beginAttempt(root, head, 1);
      saveCompleted(root, head, { ok: true, clean: true, code: 0 }, only);
      expect(lookupSavedResult(root, head).status).toBe('passed');
    });
  });

  test('a marker that names no positive pid is unreadable, never running (pid 0 probes a process group)', () => {
    withRoot((root) => {
      mkdirSync(savedResultDirectory(root), { recursive: true });
      for (const marker of ['{}', '{"pid":0}', '{"pid":-3}', '{"pid":"7"}']) {
        writeFileSync(join(savedResultDirectory(root), `${head}.running.json`), marker);
        expect(lookupSavedResult(root, head)).toMatchObject({ status: 'unreadable' });
      }
    });
  });

  test('refuses a name that is not a full commit SHA', () => {
    withRoot((root) => {
      expect(() => lookupSavedResult(root, '../escape')).toThrow();
      expect(() => beginAttempt(root, 'main')).toThrow();
    });
  });
});
