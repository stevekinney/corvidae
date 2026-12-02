import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

// The engine runs inside a SQLite-backed Durable Object whose alarm is its only clock.
await runSuiteInWorkerd({
  suite: new URL('./durable-object.workerd-suite.ts', import.meta.url).pathname,
  durableObjects: { ENGINE_HOST: { className: 'EngineHost', useSQLite: true } },
  durableObjectClasses: {
    EngineHost: new URL('./durable-object.workerd-fixture.ts', import.meta.url).pathname,
  },
});
