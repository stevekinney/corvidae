import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

const fixture = new URL('./weft-durable-object.workerd-fixture.ts', import.meta.url).pathname;

// The engine runs inside a SQLite-backed Durable Object whose alarm is its only clock.
await runSuiteInWorkerd({
  suite: new URL('./weft-durable-object.workerd-suite.ts', import.meta.url).pathname,
  durableObjects: {
    ENGINE_HOST: { className: 'EngineHost', useSQLite: true },
    MAINTENANCE_HOST: { className: 'MaintenanceEngineHost', useSQLite: true },
  },
  durableObjectClasses: { EngineHost: fixture, MaintenanceEngineHost: fixture },
});
