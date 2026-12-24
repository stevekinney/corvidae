import { runSuiteInWorkerd } from '@lostgradient/workerd-testing';

const fixture = new URL('./fixtures/person-sessions.test-support.ts', import.meta.url).pathname;

// The Durable Object store only exists inside workerd, so the shared suites run there.
await runSuiteInWorkerd({
  suite: new URL('./sessions.workerd-suite.ts', import.meta.url).pathname,
  d1Databases: ['DB'],
  durableObjects: {
    PERSON_SESSIONS: { className: 'PersonSessions', useSQLite: true },
    KEY_VALUE_SESSIONS: 'KeyValuePersonSessions',
  },
  durableObjectClasses: { PersonSessions: fixture, KeyValuePersonSessions: fixture },
});
