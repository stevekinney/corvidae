import type { HomeEnvironment } from './installation.ts';

/** The one place the Worker command reads the host's environment. */
export function readHomeEnvironment(): HomeEnvironment {
  return {
    HOME: process.env['HOME'],
    CORVIDAE_WORKER_HOME: process.env['CORVIDAE_WORKER_HOME'],
  };
}
