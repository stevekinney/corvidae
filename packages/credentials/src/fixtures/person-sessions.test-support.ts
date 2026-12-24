/** The application's half of the Durable Object store, on the suite's clock. */
import { DurableObject } from 'cloudflare:workers';

import { sessionObject, type SessionObjectCall } from '../sessions.ts';
import {
  contractClock,
  faultyObjectStorage,
  storeFaults,
} from './session-contract.test-support.ts';

/** What the alarms of every object told their listener. */
export const endedByAlarm: { personId: string; sessionIds: string[] }[] = [];

/** Faults inside every object's storage. Idle until a case arms one. */
export const objectFaults = storeFaults();

/** One object per person, as an application would write it. */
export class PersonSessions extends DurableObject {
  #sessions = sessionObject(faultyObjectStorage(this.ctx.storage, objectFaults), {
    now: contractClock.now,
    onSessionsEnded: (ended) => {
      endedByAlarm.push(ended);
    },
  });

  sessions(call: SessionObjectCall) {
    return this.#sessions.call(call);
  }

  override async alarm() {
    await this.#sessions.alarm();
  }
}

/** The same class, bound without SQLite, so that it keeps key-value storage. */
export class KeyValuePersonSessions extends PersonSessions {}
