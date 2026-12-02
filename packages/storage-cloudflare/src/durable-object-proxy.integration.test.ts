import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

// The adapter throws when it is used outside its Durable Object, so these cases run inside workerd.
await runSuiteInWorkerd({
  suite: new URL('./fixtures/proxy.workerd-suite.ts', import.meta.url).pathname,
  durableObjects: { SQL_OBJECT: { className: 'SqlObject', useSQLite: true } },
  durableObjectClasses: {
    SqlObject: new URL('./fixtures/sql-object.ts', import.meta.url).pathname,
  },
});
