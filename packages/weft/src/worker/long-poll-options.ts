// ---------------------------------------------------------------------------
// LongPollWorker construction options
// ---------------------------------------------------------------------------

import type { ActivityInterceptor } from '../core/interceptor.ts';
import type { WorkerManifest } from './manifest/index.ts';
import type { RemoteWorkerOptions } from './options.ts';
import type { RemoteWorkerWorkflowDefinition } from './workflow-activity-binding.ts';

/**
 * Options accepted by `new LongPollWorker(...)`. `serverUrl` is the server's `http:` or `https:`
 * origin, and `headers` carries the credentials for registration and every later request.
 */
export interface LongPollWorkerOptions {
  serverUrl: string;
  workflows: Record<string, RemoteWorkerWorkflowDefinition>;
  deploymentName: string;
  buildId: string;
  concurrency?: number;
  queue?: string;
  artifactDigest?: string;
  manifest?: WorkerManifest;
  /** Runtime name reported in the manifest, such as `'bun'` or `'node'`. Defaults to `'unknown'`. */
  runtimeName?: string;
  runtimeVersion?: string;
  startedAt?: number;
  capabilities?: RemoteWorkerOptions['capabilities'];
  pollTimeout?: number; // ms, default: 30000
  heartbeatIntervalMs?: number;
  headers?: Record<string, string>;
  interceptors?: ActivityInterceptor[];
  disconnectTimeoutMs?: number;
  resultRetryBaseDelayMs?: number;
  resultRetryMaxDelayMs?: number;
}

/** Construction options including the knobs kept off the public {@link LongPollWorkerOptions}. */
export interface InternalLongPollWorkerOptions extends LongPollWorkerOptions {
  /** How often the session's lease is renewed, whether or not the worker is polling. */
  sessionKeepAliveIntervalMs?: number;
  /**
   * Pause used between registration retries, polls at capacity, and failed polls.
   * Defaults to the portable `sleep`; tests inject one to observe or skip a back-off.
   */
  sleep?: (milliseconds: number) => Promise<void>;
}
