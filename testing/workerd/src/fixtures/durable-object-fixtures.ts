import { DurableObject } from 'cloudflare:workers';

/** A plain class with no `fetch`: a plain request to it gets the runtime's own answer. */
export class Silent {
  constructor(readonly state: unknown) {}
}

/** A plain class with no `fetch`, used only to list the objects of one namespace. */
export class Roster {
  constructor(readonly state: unknown) {}
}

/** A subclass of `DurableObject` with SQL storage, an alarm and an instance field. */
export class Ledger extends DurableObject {
  scratch: string | undefined;

  async alarm(): Promise<void> {
    const ran = Number((await this.ctx.storage.get('alarms-run')) ?? 0);
    await this.ctx.storage.put('alarms-run', ran + 1);
  }
}
