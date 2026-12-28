/**
 * The host side of one personal Worker installation: enrollment against the version 1 pairing
 * contract, a versioned stored binding, and a generation-bound authority check. Storage, secrets,
 * the controller adapter and the clock are injected.
 *
 * @module worker-host
 */
export {
  ENROLLMENT_RECORD_VERSION,
  decodeEnrollmentRecord,
  encodeEnrollmentRecord,
  type DecodedEnrollmentRecord,
  type EnrollmentBinding,
  type EnrollmentRecord,
} from './enrollment-record.ts';
export { ENROLLMENT_STORAGE_KEY } from './enrollment-store.ts';
export type { WorkerPairingIdentity } from './pairing-identity.ts';
export type * from './types.ts';
export { createWorkerBinding } from './worker-binding.ts';
export {
  createWorkerConnectionActivities,
  type LocalConnectionGrant,
  type WorkerConnectionActivities,
  type WorkerConnectionEnrollment,
  type WorkerConnectionPorts,
  type WorkerConnectionRequest,
  type WorkerConnectionResult,
  type WorkerConnectionSummary,
  type WorkerModelActivity,
  type WorkerProviderCall,
} from './worker-connection.ts';
export { createWorkerHost, type WorkerHost } from './worker-host.ts';
export { WORKER_POSITION_STORAGE_KEY, decodeWorkerPosition } from './worker-position.ts';
