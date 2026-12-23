import type { HomeEnvironment } from './installation.ts';

/** The one place the Worker command reads the host's environment. */
export function readHomeEnvironment(): HomeEnvironment {
  return {
    HOME: process.env['HOME'],
    CORVIDAE_WORKER_HOME: process.env['CORVIDAE_WORKER_HOME'],
  };
}

/**
 * Keeps a loopback controller off the host's proxy. Plain HTTP is allowed only there, and a proxy
 * would read the code and proof. HTTPS through a proxy is a tunnel it cannot read.
 */
export function bypassProxyForLoopback(): void {
  const hosts = 'localhost,127.0.0.1,[::1],::1';
  const joined = (current: string | undefined) => (current ? `${current},${hosts}` : hosts);
  process.env['NO_PROXY'] = joined(process.env['NO_PROXY']);
  process.env['no_proxy'] = joined(process.env['no_proxy']);
}
