import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

// The adapter throws when it is used outside its Durable Object, so the contract runs inside workerd.
await runSuiteInWorkerd({
  suite: new URL('./cloudflare.workerd-suite.ts', import.meta.url).pathname,
  modules: {
    '@lostgradient/storage/testing': new URL('./fixtures/storage-contract.ts', import.meta.url)
      .pathname,
  },
  durableObjects: { SQL_OBJECT: { className: 'SqlObject', useSQLite: true } },
  durableObjectClasses: {
    SqlObject: new URL('./fixtures/sql-object.ts', import.meta.url).pathname,
  },
});
