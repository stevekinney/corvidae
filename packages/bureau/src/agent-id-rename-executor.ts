/**
 * Resumable saved file-agent identifier cutover (COR-2428).
 *
 * The agent source and its references do not share one transaction.  The
 * durable intent is therefore the authority for every retry.  Callers supply
 * fenced capture and write adapters for their own stores: a source adapter
 * compares the file hash, schedules compare their revisions, workflows their
 * hashes, and hooks their revisions.
 */

import type { AgentIdRenameRecord, AgentIdRenameStore } from './agent-id-rename-store';
import type { AgentReferenceDigest } from './agent-reference-documents';
import type { StoredDefinitionEditor } from './definition-editor';

export interface AgentIdRenameAdapter {
  /** Capture every dependent mutation and confirm the source hash before reserving the target. */
  capture(from: string, expectedHash: string): Promise<void>;
  /** Refuse a known unavailable target before any target publication begins. */
  validateTarget(record: AgentIdRenameRecord): Promise<void>;
  /** Publish the unchanged source bytes to the absent target. Must be idempotent for this intent. */
  publishTarget(record: AgentIdRenameRecord): Promise<void>;
  /** Rewrite schedules, workflows, and hooks using their captured conditional fences. */
  rewriteDependents(record: AgentIdRenameRecord): Promise<void>;
  /** Remove the old source after all references have committed. Must be idempotent for this intent. */
  retireSource(record: AgentIdRenameRecord): Promise<void>;
}

export interface AgentIdRenameExecutor {
  /**
   * Resume or begin the exact source/target request.  A completed request
   * returns its receipt before reading mutable stores.  A conflicting active
   * request is refused by the rename store.
   */
  rename(
    from: string,
    to: string,
    expectedHash: string,
    target?: AgentIdRenameRecord['target'],
    renamer?: StoredDefinitionEditor,
    read?: readonly AgentReferenceDigest[],
  ): Promise<AgentIdRenameRecord>;
}

export function createAgentIdRenameExecutor(
  store: AgentIdRenameStore,
  adapter: AgentIdRenameAdapter,
): AgentIdRenameExecutor {
  return {
    async rename(from, to, expectedHash, target, renamer, read) {
      const completed = await store.completed(from, to);
      if (completed !== undefined) {
        if (completed.sourceHash !== expectedHash)
          throw new Error(
            `The completed identifier change from "${from}" has another source hash.`,
          );
        if (JSON.stringify(completed.target) !== JSON.stringify(target))
          throw new Error(
            `The completed identifier change from "${from}" has another target payload.`,
          );
        return completed;
      }

      // A source retirement can commit immediately before the process loses its
      // phase receipt.  The cutover journal is then the durable proof that this
      // exact request owns the absent source; recapturing it would turn a safe
      // retry into a permanent conflict.  Earlier phases still capture first.
      const active = await store.get(from);
      const resumesSourceRetirement =
        active?.from === from &&
        active.to === to &&
        active.sourceHash === expectedHash &&
        JSON.stringify(active.target) === JSON.stringify(target) &&
        active.phase === 'cutover';
      if (!resumesSourceRetirement) await adapter.capture(from, expectedHash);
      let record = await store.reserve(
        {
          from,
          to,
          sourceHash: expectedHash,
          ...(target === undefined ? {} : { target }),
        },
        renamer,
        read,
      );
      if (record.phase === 'prepared') {
        try {
          await adapter.validateTarget(record);
        } catch (error) {
          // Validation runs before a target write. Only this exact prepared receipt can be
          // released; later phases may have published bytes and must remain resumable.
          await store.clear(record);
          throw error;
        }
        record = await store.advance(record, 'target-validated');
      }
      if (record.phase === 'target-validated') {
        await adapter.publishTarget(record);
        record = await store.advance(record, 'target-published');
      }
      if (record.phase === 'target-published') {
        await adapter.rewriteDependents(record);
        record = await store.advance(record, 'cutover');
      }
      await adapter.retireSource(record);
      if (!(await store.complete(record))) {
        const replay = await store.completed(from, to);
        if (replay !== undefined) return replay;
        throw new Error(`The identifier change from "${from}" changed while completing.`);
      }
      return record;
    },
  };
}
