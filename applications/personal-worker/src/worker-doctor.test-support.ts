/**
 * What `doctor`'s tests share: the strict shape of its version 1 report, and a byte-exact picture
 * of a directory with the only changes a run may make to it.
 */
import { WORKER_CAPABILITIES } from '@lostgradient/backchannel/worker-contracts';
import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';

const uuid = z.uuid();
const version = z.string().regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/);
const unavailable = z.literal('unknown');

/** Every key listed and every string from a closed set, a UUID, a version or an instant. */
export const reportSchema = z.strictObject({
  version: z.literal(1),
  worker: version,
  workerContract: z.literal(1),
  runtime: z.strictObject({
    bun: version,
    platform: z.enum(['darwin', 'linux', 'other']),
    host: z.enum(['personal-machine', 'unsupported-platform', 'container', 'unknown']),
  }),
  installation: z.strictObject({
    state: z.enum(['present', 'absent', 'several', 'unreadable', 'newer']),
    installationId: z.union([uuid, z.enum(['unknown', 'not_applicable'])]),
  }),
  guard: z.enum(['free', 'held', 'stale', 'unreadable', 'unknown', 'not_applicable']),
  pairing: z.strictObject({
    state: z.enum([
      'unpaired',
      'pairing',
      'confirmed',
      'active',
      'revoked',
      'unpairing',
      'unreadable',
      'newer',
      'unknown',
      'not_applicable',
    ]),
    installationId: z.union([uuid, z.enum(['unknown', 'not_applicable'])]),
    credential: z.enum(['present', 'absent', 'unreadable', 'not_applicable', 'unknown']),
    revocation: z.enum(['confirmed', 'unconfirmed', 'not_applicable', 'unknown']),
  }),
  connections: z.strictObject({
    state: z.enum([
      'none',
      'read',
      'unreadable',
      'newer',
      'removal_unfinished',
      'unknown',
      'not_applicable',
    ]),
    entries: z.array(
      z.strictObject({
        provider: z.enum(['chatgpt', 'openai']),
        record: z.enum(['present', 'absent']),
      }),
    ),
  }),
  controller: z.enum([
    'not_requested',
    'not_checked',
    'current',
    'expired',
    'revoked',
    'replaced',
    'owner_changed',
    'old_copy',
    'not_recognized',
    'unreachable',
    'inconclusive',
  ]),
  live: z.strictObject({
    state: z.union([
      unavailable,
      z.enum(['connecting', 'registered', 'admitting', 'draining', 'stopped']),
    ]),
    healthy: z.union([unavailable, z.boolean()]),
    ready: z.union([unavailable, z.boolean()]),
    capabilities: z.union([unavailable, z.array(z.enum(WORKER_CAPABILITIES))]),
    lastRegistration: z.union([unavailable, z.iso.datetime()]),
    providerSession: unavailable,
    quota: unavailable,
  }),
  findings: z.array(z.string().regex(/^[a-z]+(_[a-z]+)*$/)),
});

export type Report = z.infer<typeof reportSchema>;

/** Every `live` field of a home with no live record, which is every home today. */
export const nothingLive: Report['live'] = {
  state: 'unknown',
  healthy: 'unknown',
  ready: 'unknown',
  capabilities: 'unknown',
  lastRegistration: 'unknown',
  providerSession: 'unknown',
  quota: 'unknown',
};

/**
 * Every entry below `root`, with its mode, size and contents. A file or directory that cannot be
 * read is still recorded with its mode and size.
 */
export function picture(root: string): Record<string, string> {
  const entries: [string, string][] = [];
  function record(path: string): void {
    const name = relative(root, path) || '.';
    const status = lstatSync(path, { throwIfNoEntry: false });
    if (status === undefined) return;
    const mode = (status.mode & 0o777).toString(8);
    if (status.isSymbolicLink()) {
      entries.push([name, `link ${readlinkSync(path)}`]);
    } else if (status.isDirectory()) {
      entries.push([name, `directory ${mode}`]);
      let names: string[];
      try {
        names = readdirSync(path).toSorted();
      } catch {
        return;
      }
      for (const child of names) record(join(path, child));
    } else {
      let digest = 'unread';
      try {
        digest = createHash('sha256').update(readFileSync(path)).digest('hex');
      } catch {
        // Mode and size still have to match.
      }
      entries.push([name, `file ${mode} ${status.size} ${digest}`]);
    }
  }
  record(root);
  return Object.fromEntries(entries);
}

const database = 'enrollment.sqlite';

const sizeOf = (entry: string | undefined) => Number(entry?.split(' ')[2]);

/**
 * That a run left `after` as it found `before`, apart from SQLite's side files: the `-shm` may
 * change or appear, an empty `-wal` may appear, and a `-wal` that was not empty may be moved into
 * the database.
 */
export function expectUntouched(
  before: Record<string, string>,
  after: Record<string, string>,
): void {
  const allowed = new Set<string>();
  for (const name of Object.keys(after)) {
    if (name.endsWith(`${database}-shm`)) allowed.add(name);
    if (name.endsWith(`${database}-wal`) && before[name] === undefined && sizeOf(after[name]) === 0)
      allowed.add(name);
  }
  for (const name of Object.keys(before)) {
    if (name.endsWith(`${database}-wal`) && sizeOf(before[name]) > 0)
      for (const each of [database, `${database}-wal`, `${database}-shm`])
        allowed.add(name.slice(0, -`${database}-wal`.length) + each);
  }
  const kept = (entries: Record<string, string>) =>
    Object.fromEntries(Object.entries(entries).filter(([name]) => !allowed.has(name)));
  expect(kept(after)).toEqual(kept(before));
}
