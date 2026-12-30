/**
 * Who last edited each schedule, hook, agent and workflow definition (COR-3421), for Bureau's own
 * use: nothing here is served over HTTP, JSON-RPC, MCP, A2A, AG-UI, events or the audit trail.
 *
 * An editor is whoever last changed what the definition does or when it runs. It is read from the
 * caller's own credential, or from the run whose tool made the write, and never from anything a
 * caller can put in a definition. It is kept in a key family of its own, so no stored form of a
 * definition changes and a release that predates it neither reads nor writes it:
 * `bureau-definition-editor:v1:<kind>:<encoded id>[:<revision>]` holds
 * `{"version":1,"digest":"…","editor":{"by":"person","principal":"…"}}`, or an
 * `{"by":"agent-run","runId":"…"}` editor, or `{"by":"deployment"}`. `digest` names the content the editor wrote, so a
 * definition changed by any other hand to other content reads as unknown. A record that is absent,
 * unreadable (bytes that are not text included), of another version, or for other content reads as
 * unknown too. The digest names content and not a write: where a release that predates this family
 * edits a definition and the recorded content comes back, or deletes it and makes it again with
 * identical content, the record matches again and names who first wrote it.
 *
 * On an install with one person (`BureauOptions.isWorkspaceShared`), content with no record of its
 * own is that person's, `anonymous:local`, which no member of a workspace is.
 *
 * `by: 'person'` means a credential's principal. It does not prove a human: a service credential
 * such as `api-key:a2a` is stored under its own name, and whoever spends a person's plan checks
 * the membership's `actorKind`.
 *
 * @module definition-editor
 */

import { sha256HexSync } from '@lostgradient/cryptography';
import {
  MemoryStorage,
  type TextValueStore,
  type TextValueStoreBatchOperation,
  textValueStore,
} from '@lostgradient/storage';
import type { DiagnosticSink } from './bureau-types/options';
import { ANONYMOUS_LOCAL_OWNER } from './owner-of-record';

/** Where the records live. */
const DEFINITION_EDITOR_KEY_PREFIX = 'bureau-definition-editor:v1:';

/** An editor an actor string can name. */
type ActorEditor =
  | { readonly by: 'person'; readonly principal: string }
  | { readonly by: 'agent-run'; readonly runId: string };

/**
 * An editor Bureau stores. No actor names `deployment`: it is stored only for what a plugin's
 * `start` creates through the host it was handed, which nothing could tell from another write later.
 */
export type StoredDefinitionEditor = ActorEditor | { readonly by: 'deployment' };

/**
 * The answer for a definition. `deployment` is the host's own code and plugins, computed where it
 * can be and stored where it cannot.
 */
export type DefinitionEditor = StoredDefinitionEditor | { readonly by: 'unknown' };

export const DEPLOYMENT_EDITOR: StoredDefinitionEditor = { by: 'deployment' };
export const UNKNOWN_EDITOR: DefinitionEditor = { by: 'unknown' };

/**
 * The definition asked about. A pin asks about the revision a run is starting on, which need not be
 * the newest; a pin that cannot be answered reads as unknown.
 */
export type DefinitionReference =
  | {
      readonly kind: 'agent';
      readonly id: string;
      /** The definition revision (for a code agent, its override version) and identity hash. */
      readonly revision?: number;
      readonly hash?: string;
    }
  | {
      readonly kind: 'workflow';
      readonly id: string;
      /** The Weft `workflowVersion` the run is pinned to. */
      readonly workflowVersion?: string;
    }
  | {
      readonly kind: 'schedule';
      readonly id: string;
      /** The input the fire received: a schedule whose input has changed since reads as unknown. */
      readonly firedInput?: unknown;
    }
  | { readonly kind: 'hook'; readonly id: string; readonly revision?: number };

/** How an actor string names the run whose tool made a write. */
const AGENT_RUN_ACTOR = 'agent-run:';

/**
 * The editor an actor string names, or `undefined` for one that is nobody in particular: no actor,
 * the uncredentialed local caller, or one of Bureau's own service principals.
 */
export function editorOfActor(actor: string | undefined): ActorEditor | undefined {
  if (actor === undefined || actor === '') return undefined;
  if (actor.startsWith(AGENT_RUN_ACTOR)) {
    const runId = actor.slice(AGENT_RUN_ACTOR.length);
    return runId === '' ? undefined : { by: 'agent-run', runId };
  }
  if (actor.startsWith('anonymous:') || actor.startsWith('system:')) return undefined;
  return { by: 'person', principal: actor };
}

/** JSON with every object's keys sorted, so equal values always have the same text. */
export function canonicalJson(value: unknown): string {
  if (value instanceof Uint8Array) return `bytes:${JSON.stringify(Array.from(value))}`;
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The digest of the content an editor wrote. */
export function definitionDigest(value: unknown): string {
  return sha256HexSync(canonicalJson(value));
}

/** The key of `id`'s editor, or of one revision of it; `rename` holds who asked to rename `id`. */
export function definitionEditorKey(
  kind: 'agent' | 'override' | 'workflow' | 'schedule' | 'hook' | 'rename',
  id: string,
  revision?: number,
): string {
  const key = `${DEFINITION_EDITOR_KEY_PREFIX}${kind}:${encodeURIComponent(id)}`;
  return revision === undefined ? key : `${key}:${String(revision)}`;
}

/** The editor with its stored keys and no others. */
function storedFormOf(editor: StoredDefinitionEditor): StoredDefinitionEditor {
  switch (editor.by) {
    case 'person':
      return { by: editor.by, principal: editor.principal };
    case 'agent-run':
      return { by: editor.by, runId: editor.runId };
    case 'deployment':
      return { by: editor.by };
  }
}

function encodeDefinitionEditor(digest: string, editor: StoredDefinitionEditor): string {
  return JSON.stringify({ version: 1, digest, editor: storedFormOf(editor) });
}

/**
 * The batch operation that records `editor` as the writer of what `digest` names, for a caller that
 * writes it in one step with its own record. A writer who is nobody removes the record.
 */
export function definitionEditorOperation(
  key: string,
  digest: string,
  editor: StoredDefinitionEditor | undefined,
): TextValueStoreBatchOperation {
  return editor === undefined
    ? { type: 'delete', key }
    : { type: 'set', key, value: encodeDefinitionEditor(digest, editor) };
}

/** Whether a read failed because the stored bytes are not text, and not because storage failed. */
function isUndecodable(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    (error as { readonly code?: unknown }).code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
  );
}

/** An own data property of `value`, so nothing inherited or computed is read. */
function own(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

/** A stored record, or `undefined` when `text` is not one this release reads. */
function parseDefinitionEditor(
  text: string | null,
): { readonly digest: string; readonly editor: StoredDefinitionEditor } | undefined {
  if (text === null) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const digest = own(value, 'digest');
  if (own(value, 'version') !== 1 || typeof digest !== 'string') return undefined;
  const editor = readStoredEditor(own(value, 'editor'));
  return editor === undefined ? undefined : { digest, editor };
}

/** A stored editor, from its own properties, or `undefined` when `value` is not one. */
export function readStoredEditor(value: unknown): StoredDefinitionEditor | undefined {
  const by = own(value, 'by');
  const principal = own(value, 'principal');
  const runId = own(value, 'runId');
  if (by === 'person' && typeof principal === 'string' && principal !== '') {
    return { by, principal };
  }
  if (by === 'agent-run' && typeof runId === 'string' && runId !== '') return { by, runId };
  if (by === 'deployment') return { by };
  return undefined;
}

/** The editor records of one Bureau. */
export interface DefinitionEditorStore {
  /** The editor of the content `digest` names, or `undefined`. Omit `digest` to accept any. */
  read(key: string, digest?: string): Promise<StoredDefinitionEditor | undefined>;
  /**
   * Records who wrote the content `digest` names, or removes the record for a writer who is nobody.
   * Call it after the definition's own write committed. A failure is reported and never fails that
   * write: the record then describes other content, or is absent, and reads as unknown.
   */
  record(key: string, digest: string, editor: StoredDefinitionEditor | undefined): Promise<void>;
  /** Removes the record. Rejects when it cannot, so a caller can stop before it writes. */
  forget(key: string): Promise<void>;
}

/** A Bureau's editor records: in its key-value store, or for this process when it has none. */
export function createBureauDefinitionEditors(
  kv: TextValueStore | undefined,
  diagnose: DiagnosticSink,
  onePerson?: () => boolean,
): DefinitionEditorStore {
  return createDefinitionEditorStore(
    kv ?? textValueStore(new MemoryStorage()),
    (message, cause) => diagnose({ level: 'error', scope: 'durable-maintenance', message, cause }),
    onePerson,
  );
}

/**
 * While `onePerson` says that only one person may use the workspace, content nobody is recorded for
 * is theirs: a key's edits, and those of its runs, are recorded. A record that can't be read could
 * be a key's, so it still answers nobody.
 */
export function createDefinitionEditorStore(
  store: TextValueStore,
  diagnose: (message: string, cause: unknown) => void,
  onePerson: () => boolean = () => false,
): DefinitionEditorStore {
  const unrecorded = (): StoredDefinitionEditor | undefined =>
    onePerson() ? { by: 'person', principal: ANONYMOUS_LOCAL_OWNER } : undefined;
  return {
    async read(key, digest) {
      let text: string | null;
      try {
        text = await store.get(key);
      } catch (error) {
        if (isUndecodable(error)) return undefined;
        throw error;
      }
      if (text === null) return unrecorded();
      const record = parseDefinitionEditor(text);
      if (record === undefined) return undefined;
      return digest === undefined || record.digest === digest ? record.editor : unrecorded();
    },
    async record(key, digest, editor) {
      try {
        if (editor === undefined) await store.delete(key);
        else await store.set(key, encodeDefinitionEditor(digest, editor));
      } catch (error) {
        diagnose('Could not record who edited a definition; it reads as unknown.', error);
      }
    },
    async forget(key) {
      await store.delete(key);
    },
  };
}
