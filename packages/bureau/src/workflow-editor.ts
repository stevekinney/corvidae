/**
 * Who last edited a workflow file (COR-3421). The editor is kept for one saved version of the
 * revision ledger (`workflow-revision-ledger.ts`) and its content digest, so a version the file
 * reached any other way, by hand or by a pause, has none.
 *
 * @module workflow-editor
 */

import {
  type DefinitionEditorStore,
  definitionEditorKey,
  type StoredDefinitionEditor,
} from './definition-editor';
import type { WorkflowFileContents } from './workflow-file';
import {
  revisionContentDigest,
  revisionContentOf,
  type WorkflowRevisionLedger,
} from './workflow-revision-ledger';

/** The digest of the version a usable file is. */
export function workflowContentDigest(file: WorkflowFileContents): string {
  return revisionContentDigest(revisionContentOf(file));
}

export interface WorkflowEditors {
  /**
   * The editor of the current content, `digest`, or, with a `workflowVersion`, of the newest
   * saved version that registered as it.
   */
  read(
    id: string,
    digest: string | undefined,
    workflowVersion?: string,
  ): Promise<StoredDefinitionEditor | undefined>;
  /**
   * COR-3422 — the editor of every saved version that registered as `workflowVersion`, one of which
   * a run of that version is using. A title, description or trigger edit keeps the version, so which
   * cannot be told. `undefined` when the list may be short: no such version, a version that cannot
   * be read, one with no editor, or a current file of that version that was never saved.
   */
  readRegistered(
    id: string,
    workflowVersion: string,
    currentDigest: string | undefined,
  ): Promise<readonly StoredDefinitionEditor[] | undefined>;
  /**
   * Drops the editor of the newest saved version, whose file is going or gone, and answers how to
   * put it back.
   */
  forget(id: string): Promise<() => Promise<void>>;
  /** Records the editor of the newest saved version, when that is the version `digest` names. */
  record(id: string, digest: string, editor: StoredDefinitionEditor | undefined): Promise<void>;
}

export function createWorkflowEditors(
  ledger: Pick<WorkflowRevisionLedger, 'history' | 'latest' | 'list'>,
  editors: DefinitionEditorStore,
): WorkflowEditors {
  const keyOf = (id: string, ordinal: number): string =>
    definitionEditorKey('workflow', id, ordinal);
  return {
    async readRegistered(id, workflowVersion, currentDigest) {
      const records = await ledger.history(id);
      const registered = records?.filter((entry) => entry.workflowVersion === workflowVersion);
      if (registered === undefined || registered.length === 0) return undefined;
      if (
        currentDigest !== undefined &&
        !registered.some((entry) => entry.contentDigest === currentDigest)
      ) {
        return undefined;
      }
      const found = await Promise.all(
        registered.map((entry) => editors.read(keyOf(id, entry.ordinal), entry.contentDigest)),
      );
      const known = found.filter((editor) => editor !== undefined);
      return known.length === found.length ? known : undefined;
    },
    async read(id, digest, workflowVersion) {
      const records = await ledger.list(id);
      const record =
        workflowVersion === undefined
          ? records.at(-1)
          : records.findLast((entry) => entry.workflowVersion === workflowVersion);
      if (record === undefined) return undefined;
      if (workflowVersion === undefined && record.contentDigest !== digest) return undefined;
      return editors.read(keyOf(id, record.ordinal), record.contentDigest);
    },
    async forget(id) {
      const latest = await ledger.latest(id);
      if (latest === undefined) return async () => {};
      const key = keyOf(id, latest.ordinal);
      const editor = await editors.read(key, latest.contentDigest);
      await editors.forget(key);
      return () => editors.record(key, latest.contentDigest, editor);
    },
    async record(id, digest, editor) {
      const latest = await ledger.latest(id);
      if (latest?.contentDigest !== digest) return;
      await editors.record(keyOf(id, latest.ordinal), digest, editor);
    },
  };
}
