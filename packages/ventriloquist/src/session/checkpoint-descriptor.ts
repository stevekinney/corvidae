import { parseArtifactReferences } from './cleanup-steps.ts';
import { parseEnvironmentRef } from './environment-ref.ts';
import { ResourceDeclarationError, readPlainFields } from './resource-declaration.ts';
import { parseExecutionKey, type ExecutionKey } from './session-record.ts';

/** The persisted checkpoint descriptor format version. A reader that meets another version refuses it. */
export const CHECKPOINT_DESCRIPTOR_VERSION = 1;

/**
 * What a host keeps to restore an application checkpoint (OC-10): the environment the producing
 * session ran in, which session produced it, and opaque references to the application state the
 * host serialized. It holds no process memory, descriptor, terminal output or input history, and
 * the packages never open a reference: the host resolves each one (COR-3084).
 *
 * It is a persisted format, so every field name here is a one-way door.
 */
export type CheckpointDescriptor = {
  /** The format version, `CHECKPOINT_DESCRIPTOR_VERSION`. */
  readonly version: 1;
  /** The environment the producing session was recorded under; a restore runs under exactly this. */
  readonly environmentRef: string;
  /** The session that produced the checkpoint. A restore starts a new session, never this one. */
  readonly key: ExecutionKey;
  /** The host's opaque references to the serialized state: at most 64, each at most 1,024 UTF-8 bytes, distinct. */
  readonly artifacts: readonly string[];
};

/**
 * Validate a descriptor and return a frozen copy no later change to the input can reach. Throws
 * `ResourceDeclarationError` (`invalid-checkpoint`) for an unknown version, a missing, extra or
 * mistyped field, a `__proto__` key, or an accessor; `invalid-environment-ref` for a malformed
 * reference; `invalid-artifact-references` for an array or reference outside the COR-3095 bounds; and
 * `SessionRecordError` (`invalid-key`) for a malformed key. Each error names a field, never its value.
 */
export function parseCheckpointDescriptor(value: unknown): CheckpointDescriptor {
  const fields = readPlainFields(value, 'checkpoint', 'invalid-checkpoint', [
    'version',
    'environmentRef',
    'key',
    'artifacts',
  ]);
  if (fields.get('version') !== CHECKPOINT_DESCRIPTOR_VERSION) {
    throw new ResourceDeclarationError(
      'invalid-checkpoint',
      'checkpoint.version',
      'is not a supported version',
    );
  }
  return Object.freeze({
    version: CHECKPOINT_DESCRIPTOR_VERSION,
    environmentRef: parseEnvironmentRef(fields.get('environmentRef'), 'checkpoint.environmentRef'),
    key: parseExecutionKey(fields.get('key')),
    artifacts: parseArtifactReferences(fields.get('artifacts')),
  });
}
