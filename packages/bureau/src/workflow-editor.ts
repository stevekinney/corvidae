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
   * Drops the editor of the newest saved version, whose file is going or gone, and answers how to
   * put it back.
   */
  forget(id: string): Promise<() => Promise<void>>;
  /** Records the editor of the newest saved version, when that is the version `digest` names. */
  record(id: string, digest: string, editor: StoredDefinitionEditor | undefined): Promise<void>;
}

export function createWorkflowEditors(
  ledger: Pick<WorkflowRevisionLedger, 'latest' | 'list'>,
  editors: DefinitionEditorStore,
): WorkflowEditors {
  const keyOf = (id: string, ordinal: number): string =>
    definitionEditorKey('workflow', id, ordinal);
  return {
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
