/**
 * The operator's actor mapping for hosted mode (COR-2273): a read-only JSON file named by
 * `--access-actors`, read once at startup.
 *
 * ```json
 * {
 *   "version": 1,
 *   "actors": [
 *     { "issuer": "https://<team>.cloudflareaccess.com", "subject": "<sub>", "actorId": "<actor>" }
 *   ]
 * }
 * ```
 *
 * The mapping gives an identity only. An actor's role and membership are the workspace
 * directory's, read on every request. No error here quotes a value from the file, so no subject
 * reaches a log.
 *
 * @module access-actors
 */
import { readFileSync, statSync } from 'node:fs';

/** A mapping file of this size holds thousands of actors. */
const MAXIMUM_FILE_BYTES = 1024 * 1024;

/** The operator's mapping from a verified identity to a workspace actor. */
export type AccessActors = {
  /** The actor a subject of `issuer` is, or `undefined` for an identity the file does not name. */
  actorFor(issuer: string, subject: string): string | undefined;
  /** Every actor the file names, once each. */
  readonly actorIds: readonly string[];
};

function refuse(reason: string): never {
  throw new Error(`The Access actors file ${reason}.`);
}

function ownEntries(value: unknown, names: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== names.length || !names.every((name) => Object.hasOwn(value, name)))
    return undefined;
  return Object.fromEntries(Object.entries(value));
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' && value.trim() === value ? value : undefined;
}

/** Parse the file's text strictly; every issuer must be `issuer`. */
export function parseAccessActors(source: string, issuer: string): AccessActors {
  let document: unknown;
  try {
    document = JSON.parse(source);
  } catch {
    // The parser's message quotes the text, which holds subjects.
    return refuse('is not JSON');
  }
  const root = ownEntries(document, ['version', 'actors']);
  if (root === undefined || root['version'] !== 1 || !Array.isArray(root['actors']))
    return refuse('must be an object holding "version": 1 and an "actors" array, and nothing else');
  if (root['actors'].length === 0) return refuse('names no actor');
  const actors = new Map<string, string>();
  for (const [index, value] of root['actors'].entries()) {
    const entry = ownEntries(value, ['issuer', 'subject', 'actorId']);
    const subject = text(entry?.['subject']);
    const actorId = text(entry?.['actorId']);
    if (entry === undefined || subject === undefined || actorId === undefined)
      return refuse(`has a malformed entry at index ${index}`);
    if (entry['issuer'] !== issuer)
      return refuse(`names an issuer other than the configured team's at index ${index}`);
    const key = JSON.stringify([issuer, subject]);
    if (actors.has(key)) return refuse(`repeats an issuer and subject at index ${index}`);
    actors.set(key, actorId);
  }
  return Object.freeze({
    actorFor: (from: string, subject: string) => actors.get(JSON.stringify([from, subject])),
    actorIds: Object.freeze([...new Set(actors.values())]),
  });
}

/** Read and parse the file at `path`. */
export function readAccessActors(path: string, issuer: string): AccessActors {
  let source: string;
  try {
    const found = statSync(path);
    if (!found.isFile() || found.size > MAXIMUM_FILE_BYTES) throw new Error('Not a usable file.');
    source = readFileSync(path, 'utf8');
  } catch {
    return refuse('could not be read as a file of at most 1 MiB');
  }
  return parseAccessActors(source, issuer);
}
