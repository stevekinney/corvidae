/**
 * Whether a connection's runtime keeps its credential on this machine, so a home that cannot hold
 * one local credential refuses it. The name of the runtime is compared here, not in the host.
 */
export function keepsLocalCredential(runtime: string): boolean {
  return runtime === 'local';
}
