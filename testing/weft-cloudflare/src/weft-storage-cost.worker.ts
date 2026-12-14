import { env } from 'cloudflare:workers';

import { quietFor } from '@lostgradient/testing/wait-until';

import { EngineHost, MaintenanceEngineHost } from './weft-durable-object.workerd-fixture.ts';
import {
  difference,
  meterOf,
  type Counters,
  type MeasuredSection,
  type Meter,
} from './weft-storage-cost-meter.ts';

/** What a workload reports: what it cost, and how much data the object holds afterwards. */
export type WorkloadReport = {
  workload: string;
  /** Logical steps the workload performs, for write amplification. */
  steps: number;
  /** What the object did before the workload: schema, engine construction and recovery. */
  startup: Counters;
  /** Everything the object did from the workload's start, the `observe` reads included. */
  total: Counters;
  /** The host calls inside the workload; work outside them (a first turn) is in `total` only. */
  sections: MeasuredSection[];
  storedBytes: number | undefined;
  /** Facts the workload checked about its own outcome. */
  observed: Record<string, unknown>;
};

export type WorkloadRequest = { workload: string; steps?: number };

/**
 * How long the parked-timer workload watches for an alarm after the run parks: four times the
 * 500 ms cadence the host used before `nextDueAt()`, so that cadence would show as several wakes.
 */
const PARKED_QUIET_MILLISECONDS = 2_000;

/** The slice of the host a workload drives: both host classes have it. */
type Host = EngineHost & { meter: Meter };

function alarmsSeen(host: Host): number {
  return host.meter.alarmCount();
}

/** Wait until `done` holds after an alarm, checking only between alarms so no read lands in one. */
async function untilAlarmsFinish(host: Host, done: () => Promise<boolean>): Promise<void> {
  for (;;) {
    // Count the alarms before looking, so one that finishes during the look is not missed.
    const seen = alarmsSeen(host);
    // The look is the test's own read, so it has its own section and is taken out of the workload.
    if (await host.meter.measure('observe', done)) return;
    await host.meter.nextAlarm(seen);
  }
}

/**
 * Wait until the object has no alarm set and none running. A workflow's result can resolve inside
 * an alarm handler, and the host may have set one more alarm for a later cadence; each of those is
 * a billed invocation, so the workload is not finished until they have run.
 */
async function untilNoAlarmRemains(host: Host): Promise<void> {
  for (;;) {
    const seen = alarmsSeen(host);
    await host.meter.alarmsIdle();
    if ((await host.meter.storage.getAlarm()) === null) return;
    await host.meter.nextAlarm(seen);
  }
}

/** Run one workload against a host and report what its storage did. */
async function runWorkload(host: Host, request: WorkloadRequest): Promise<WorkloadReport> {
  const { meter } = host;
  const startup = meter.startup();
  const observed: Record<string, unknown> = {};
  let steps = 1;
  switch (request.workload) {
    case 'sleep': {
      const id = await meter.measure('accept', () => host.begin('sleeper', '1s'));
      observed['result'] = await host.engine.getHandle(id).result();
      break;
    }
    case 'sequence': {
      steps = request.steps ?? 10;
      const id = await meter.measure('accept', () =>
        host.begin('sequence', { name: 'cost', steps }),
      );
      observed['result'] = await host.engine.getHandle(id).result();
      break;
    }
    case 'signal': {
      const id = await meter.measure('accept', () => host.begin('signaller', null));
      await untilAlarmsFinish(host, async () => {
        const state = await host.engine.get(id);
        return state?.waitingForSignals?.includes('go') === true;
      });
      await meter.measure('signal', () => host.engine.signal(id, 'go', 'payload'));
      observed['result'] = await host.engine.getHandle(id).result();
      break;
    }
    case 'parked-timer': {
      // One run waits on a one-hour timer. The bench cannot wait an hour, so it proves the two
      // halves of "no wake before the due time": the only alarm the object holds is set for the
      // timer's due time, and none runs in a quiet stretch after the run parks.
      const wakesBefore = alarmsSeen(host);
      const id = await meter.measure('accept', () => host.beginSettled('sleeper', '1h'));
      await meter.alarmsIdle();
      await quietFor(PARKED_QUIET_MILLISECONDS);
      const dueAt = await host.engine.nextDueAt();
      const alarm = await meter.storage.getAlarm();
      const state = await host.engine.get(id);
      const alarmIsEarly = alarm === null || alarm < (dueAt ?? 0);
      observed['status'] = state?.status;
      observed['dueAt'] = dueAt ?? null;
      observed['alarmAt'] = alarm;
      observed['alarmWakesBeforeDue'] = alarmsSeen(host) - wakesBefore + (alarmIsEarly ? 1 : 0);
      break;
    }
    case 'idle-maintenance': {
      await meter.measure('runMaintenance', () => host.engine.runMaintenance());
      await host.alarm();
      break;
    }
    case 'retention-sweep': {
      const { id, status } = await meter.measure('accept', () => host.complete('retained', 'cost'));
      observed['statusBeforeSweep'] = status;
      await untilAlarmsFinish(host, async () => {
        // A swept run is gone from storage: `get` answers nothing for it.
        const state = await host.engine.get(id);
        return !state;
      });
      observed['swept'] = true;
      break;
    }
    case 'start-one': {
      // One of several requests that reach the object at once: the caller sends them in parallel.
      observed['id'] = await meter.measure('accept', () => host.begin('ticker', null));
      break;
    }
    case 'summary': {
      // What the object holds after those requests: every start must be there, once.
      const started = await host.engine.list({ type: 'ticker' });
      steps = Math.max(started.items.length, 1);
      observed['started'] = started.items.length;
      observed['distinctIds'] = new Set(started.items.map((run) => run.id)).size;
      break;
    }
    default:
      throw new Error(`Unknown workload ${request.workload}`);
  }
  // The concurrent-start requests answer before their alarms; a parked timer's alarm is an hour
  // away; the others wait for every alarm.
  if (
    request.workload !== 'start-one' &&
    request.workload !== 'summary' &&
    request.workload !== 'parked-timer'
  ) {
    await untilNoAlarmRemains(host);
  }
  return {
    workload: request.workload,
    steps,
    startup,
    total: difference(meter.snapshot(), startup),
    sections: meter.sections(),
    storedBytes: meter.storedBytes(),
    observed,
  };
}

/** A host with no retention: the configuration an object uses when it sweeps nothing. */
export class PlainCostHost extends EngineHost {
  get meter(): Meter {
    return meterOf(this.ctx);
  }

  protected override storageSql() {
    return this.meter.storage.sql;
  }

  protected override alarmStorage() {
    return this.meter.storage;
  }

  override async alarm(): Promise<void> {
    await this.meter.runAlarm(() => super.alarm());
  }

  async fetch(request: Request): Promise<Response> {
    const body = (await request.json()) as WorkloadRequest;
    return Response.json(await runWorkload(this, body));
  }
}

/** A host that keeps checkpoint history and sweeps `retained` runs. */
export class RetainingCostHost extends MaintenanceEngineHost {
  get meter(): Meter {
    return meterOf(this.ctx);
  }

  protected override storageSql() {
    return this.meter.storage.sql;
  }

  protected override alarmStorage() {
    return this.meter.storage;
  }

  override async alarm(): Promise<void> {
    await this.meter.runAlarm(() => super.alarm());
  }

  async fetch(request: Request): Promise<Response> {
    const body = (await request.json()) as WorkloadRequest;
    return Response.json(await runWorkload(this, body));
  }
}

type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
};

/** `POST /<binding>/<object name>` with a workload request runs it in that object. */
export default {
  async fetch(request: Request): Promise<Response> {
    const [, binding = '', name = ''] = new URL(request.url).pathname.split('/');
    const namespace = env[binding] as Namespace | undefined;
    if (namespace === undefined) return new Response(`No binding ${binding}`, { status: 404 });
    return namespace.get(namespace.idFromName(name)).fetch(request);
  },
};
