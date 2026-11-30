/**
 * The S3-backed {@link DefinitionSource} that `agentObjectSource` and `workflowObjectSource` are
 * built on (COR-1762): one object per definition under a key prefix, the key's name minus the
 * extension as the identifier, loaded and polled through `polled-objects.ts`.
 *
 * `DefinitionEntry.hash` and every `expectedHash` are the SHA-256 of the bytes, as in every source.
 * An object's ETag is used for nothing but the condition on a write or delete: the source reads
 * the object, checks the hash of what it read, and sends that read's ETag as `If-Match` (or
 * `If-None-Match: *` to create), so the store, not this process, fences the change. Whether a delete
 * is fenced depends on the store: the store COR-1759 probed (a Railway bucket) honors `If-Match` on
 * `DELETE`, but AWS S3 honors it only for directory buckets, so a store that ignores the header
 * makes a delete unconditional (the hash check just before it still runs). A refusal
 * (`412`, or `404` for a key that vanished) reads the object again, and rejects with a
 * {@link SourceConflictError} carrying the hash of what is there now, or `null` when nothing is.
 *
 * @module object-source
 */

import { createDefaultRuntimeServices, type RuntimeServices } from '@lostgradient/lifecycle';

import {
  type DefinitionEntry,
  type DefinitionSource,
  type DefinitionSourceHost,
  hashDefinitionBytes,
  type SiblingRead,
  type SiblingWrite,
  SourceConflictError,
} from './definition-source';
import { type ObjectLocation } from './object-operations';
import type { ObjectWriteCondition, S3ObjectStoreOperations } from '@lostgradient/hoard';
import { OBJECT_POLL_INTERVAL_MILLISECONDS, createPolledObjects } from './polled-objects';
import { assertSafeIdentifier } from './safe-identifier';

/** The options both object-source constructors take. */
export interface ObjectSourceOptions {
  /**
   * The S3-capable operations the objects are read and written through. Bureau reads no
   * environment and never sees credentials.
   */
  readonly operations: S3ObjectStoreOperations;
  /** How often the prefix is rescanned, in milliseconds. Defaults to 1000. */
  readonly pollIntervalMilliseconds?: number | undefined;
  /**
   * Poll for changes. Defaults to `true`; `false` means no timer, and a change is picked up by the
   * next `load()`.
   */
  readonly watch?: boolean | undefined;
  /** The runtime whose timers drive the poll. Defaults to the Bureau's, or the real clock. */
  readonly runtime?: RuntimeServices | undefined;
  /** Where poll failures are reported. Defaults to the Bureau's channel. */
  readonly diagnose?: ((message: string, cause: unknown) => void) | undefined;
}

export interface ObjectSourceShape {
  readonly location: ObjectLocation;
  /** What the prefix holds, for diagnostics: `agent object source`. */
  readonly label: string;
  /** The extension a key must end in exactly, such as `.md`. */
  readonly extension: string;
  /** The largest object read, in bytes. */
  readonly sizeLimit: number;
  /** The `Content-Type` written objects carry. */
  readonly contentType: string;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new TypeError(`"${name}" must be a string.`);
  return value;
}

/** Check the arguments at the exported boundary; the type annotations do not guard a JavaScript caller. */
function validate(
  location: ObjectLocation,
  options: ObjectSourceOptions,
): { readonly prefix: string; readonly pollInterval: number } {
  if (typeof location !== 'object' || location === null) {
    throw new TypeError('"location" must be { bucket, prefix }.');
  }
  const bucket = requireString(location.bucket, 'location.bucket');
  const prefix = requireString(location.prefix, 'location.prefix');
  if (bucket === '') throw new TypeError('"location.bucket" must not be empty.');
  if (prefix.startsWith('/')) throw new TypeError('"location.prefix" must not start with "/".');
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('The options must include a "client".');
  }
  const { operations } = options;
  if (
    typeof operations !== 'object' ||
    operations === null ||
    typeof operations.list !== 'function' ||
    typeof operations.read !== 'function' ||
    typeof operations.put !== 'function' ||
    typeof operations.remove !== 'function'
  ) {
    throw new TypeError('"options.operations" must be S3 object-store operations.');
  }
  const pollInterval = options.pollIntervalMilliseconds ?? OBJECT_POLL_INTERVAL_MILLISECONDS;
  if (!Number.isFinite(pollInterval) || pollInterval <= 0) {
    throw new TypeError('"options.pollIntervalMilliseconds" must be a positive number.');
  }
  return {
    // A prefix is a folder: `agents` and `agents/` both mean the objects directly under `agents/`.
    prefix: prefix === '' || prefix.endsWith('/') ? prefix : `${prefix}/`,
    pollInterval,
  };
}

/**
 * A {@link DefinitionSource} over the objects under a key prefix. `readBeside` reads another
 * object under the same prefix by its path (`agent-object-source.ts` checks the path first).
 */
export type ObjectSource = DefinitionSource & {
  readBeside(
    path: string,
    options: { readonly limit: number; readonly unlessStamp?: string | undefined },
  ): Promise<SiblingRead>;
  /** Creates an object under the source prefix only when it is absent. */
  writeBeside(path: string, bytes: Uint8Array): Promise<SiblingWrite | undefined>;
  /** The poll interval, or `undefined` under `watch: false`. */
  readonly pollIntervalMilliseconds: number | undefined;
};

/** A {@link DefinitionSource} over the objects under a key prefix. */
export function createObjectSource(
  shape: ObjectSourceShape,
  options: ObjectSourceOptions,
): ObjectSource {
  // Everything the source reads from the caller's objects is taken now, before any await.
  const { prefix, pollInterval } = validate(shape.location, options);
  const { operations } = options;
  const { extension } = shape;
  const keyOf = (id: string): string => `${prefix}${id}${extension}`;
  let host: DefinitionSourceHost | undefined;
  let fallbackRuntime: RuntimeServices | undefined;
  const diagnose = options.diagnose;
  const polled = createPolledObjects({
    operations,
    prefix,
    label: shape.label,
    extension,
    sizeLimit: shape.sizeLimit,
    pollIntervalMilliseconds: pollInterval,
    runtime: () =>
      options.runtime ?? host?.runtime ?? (fallbackRuntime ??= createDefaultRuntimeServices()),
    diagnose: (message: string, cause: unknown) => {
      const report = diagnose ?? host?.diagnose;
      if (report !== undefined) report(message, cause);
      else process.stderr.write(`[bureau] ${message} ${String(cause)}\n`);
    },
    ...(options.watch === undefined ? {} : { watch: options.watch }),
  });

  /** The conflict for a refused change: what the object is now, read again. */
  async function conflict(id: string, expectedHash: string | null): Promise<SourceConflictError> {
    const current = await operations.read(keyOf(id));
    return new SourceConflictError(
      id,
      expectedHash,
      current === undefined ? null : hashDefinitionBytes(current.bytes),
    );
  }

  let subscribers = 0;

  return {
    attach(lent) {
      host = lent;
    },

    pollIntervalMilliseconds: options.watch === false ? undefined : pollInterval,

    async readBeside(path, { limit, unlessStamp }) {
      const key = `${prefix}${path}`;
      // The listing reports a size, so an object over the limit is never read in full. The key
      // itself is the first match of its own prefix, so it is on the first page when it exists.
      const page = await operations.list(key);
      const listed = page.objects.find((candidate) => candidate.key === key);
      if (listed === undefined) return { kind: 'missing' };
      if (listed.size > limit) return { kind: 'too-large', size: listed.size };
      // The listing's ETag says whether the object changed: no GET when it is the one last read.
      if (listed.etag !== '' && unlessStamp === listed.etag) return { kind: 'unchanged' };
      const read = await operations.read(key);
      if (read === undefined) return { kind: 'missing' };
      if (read.bytes.byteLength > limit) return { kind: 'too-large', size: read.bytes.byteLength };
      return { kind: 'found', bytes: read.bytes, stamp: read.etag === '' ? undefined : read.etag };
    },

    async writeBeside(path, bytes) {
      const key = `${prefix}${path}`;
      const owned = bytes.slice();
      const result = await operations.put(key, owned, { kind: 'absent' });
      if (result.outcome === 'refused') return undefined;
      const { etag } = result;
      return {
        async rollback() {
          // A provider without a successful-write ETag cannot prove this is still our object.
          // Keep it rather than issuing an unconditional delete against a later writer's bytes.
          if (etag === undefined || etag === '') return;
          const current = await operations.read(key);
          if (current?.etag === etag) await operations.remove(key, etag);
        },
      };
    },

    async load(): Promise<readonly DefinitionEntry[]> {
      await polled.refresh();
      return [...polled.entries().values()];
    },

    watch(listener) {
      const unsubscribe = polled.onChange(listener);
      subscribers += 1;
      if (subscribers === 1) polled.startWatching();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        unsubscribe();
        subscribers -= 1;
        if (subscribers === 0) polled.stopWatching();
      };
    },

    async write(id, bytes, { expectedHash }) {
      assertSafeIdentifier(id);
      // The caller owns `bytes`; the write reads them after awaits, so it works from a copy.
      const owned = bytes.slice();
      const key = keyOf(id);
      let condition: ObjectWriteCondition = { kind: 'absent' };
      if (expectedHash !== null) {
        const current = await operations.read(key);
        const actual = current === undefined ? null : hashDefinitionBytes(current.bytes);
        if (current === undefined || actual !== expectedHash) {
          throw new SourceConflictError(id, expectedHash, actual);
        }
        condition = { kind: 'etag', etag: current.etag };
      }
      const result = await operations.put(key, owned, condition);
      if (result.outcome === 'refused') throw await conflict(id, expectedHash);
      return { id, bytes: owned, hash: hashDefinitionBytes(owned) };
    },

    async delete(id, { expectedHash }) {
      assertSafeIdentifier(id);
      const key = keyOf(id);
      const current = await operations.read(key);
      const actual = current === undefined ? null : hashDefinitionBytes(current.bytes);
      if (current === undefined || actual !== expectedHash) {
        throw new SourceConflictError(id, expectedHash, actual);
      }
      if ((await operations.remove(key, current.etag)) === 'refused') {
        throw await conflict(id, expectedHash);
      }
    },
  };
}
