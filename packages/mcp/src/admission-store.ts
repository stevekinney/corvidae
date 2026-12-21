/** Atomic state used by request admission. Keys are host-selected opaque identifiers. */
export interface AdmissionStore {
  /** Consume one attempt, returning zero or the retry delay in milliseconds. */
  consume(key: string, maximum: number, windowMilliseconds: number): Promise<number>;
  /** Count unexpired attempts without recording an attempt. */
  count(key: string, windowMilliseconds: number): Promise<number>;
  /** Atomically acquire a uniquely identified expiring concurrency slot. */
  acquire(key: string, maximum: number, leaseMilliseconds: number): Promise<string | null>;
  /** Extend only a still-live slot; expired or released slots cannot return. */
  renew(key: string, identifier: string, leaseMilliseconds: number): Promise<boolean>;
  /** Idempotently remove exactly this holder. */
  release(key: string, identifier: string): Promise<void>;
}

/** Only EVAL is required; the host owns connection, authentication and reconnection. */
export interface AdmissionRedisClient {
  /** Execute the supplied script atomically using Redis EVAL semantics. */
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

function positive(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError('Invalid admission limit');
}

/** In-process development store. Expired windows and leases are removed on every operation. */
export function createMemoryAdmissionStore(now: () => number = Date.now): AdmissionStore {
  const windows = new Map<string, number[]>();
  const leases = new Map<string, Map<string, number>>();
  const deadlines = new Map<string, number>();
  const sweep = () => {
    const time = now();
    for (const [key, deadline] of deadlines)
      if (deadline <= time) {
        deadlines.delete(key);
        windows.delete(key);
      }
    for (const [key, entries] of leases) {
      for (const [identifier, deadline] of entries)
        if (deadline <= time) entries.delete(identifier);
      if (entries.size === 0) leases.delete(key);
    }
    return time;
  };
  const current = (key: string, duration: number) => {
    positive(duration);
    const time = sweep();
    const entries = (windows.get(key) ?? []).filter((entry) => entry > time - duration);
    if (entries.length) windows.set(key, entries);
    else windows.delete(key);
    return { time, entries };
  };
  return {
    async consume(key, maximum, duration) {
      positive(maximum);
      const { time, entries } = current(key, duration);
      if (entries.length >= maximum) return Math.max(1, entries[0]! + duration - time);
      entries.push(time);
      windows.set(key, entries);
      deadlines.set(key, time + duration);
      return 0;
    },
    async count(key, duration) {
      return current(key, duration).entries.length;
    },
    async acquire(key, maximum, duration) {
      positive(maximum);
      positive(duration);
      const time = sweep();
      const entries = leases.get(key) ?? new Map<string, number>();
      if (entries.size >= maximum) return null;
      const identifier = crypto.randomUUID();
      entries.set(identifier, time + duration);
      leases.set(key, entries);
      return identifier;
    },
    async renew(key, identifier, duration) {
      positive(duration);
      const time = sweep();
      const entries = leases.get(key);
      if (!entries?.has(identifier)) return false;
      entries.set(identifier, time + duration);
      return true;
    },
    async release(key, identifier) {
      sweep();
      const entries = leases.get(key);
      entries?.delete(identifier);
      if (entries?.size === 0) leases.delete(key);
    },
  };
}

// Redis's clock makes expiry independent of clock skew between application hosts.
const clock = `local time = redis.call('TIME'); local now = tonumber(time[1])*1000 + math.floor(tonumber(time[2])/1000); `;
const consume =
  clock +
  `
local duration = tonumber(ARGV[1]); local maximum = tonumber(ARGV[2]);
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now-duration)
if redis.call('ZCARD', KEYS[1]) >= maximum then
 local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES'); return math.max(1, tonumber(oldest[2])+duration-now)
end
redis.call('ZADD', KEYS[1], now, ARGV[3]); redis.call('PEXPIRE', KEYS[1], duration); return 0`;
const count =
  clock +
  `redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now-tonumber(ARGV[1])); return redis.call('ZCARD', KEYS[1])`;
const acquire =
  clock +
  `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], now+tonumber(ARGV[1]), ARGV[3]); redis.call('PEXPIRE', KEYS[1], ARGV[1]); return 1`;
const renew =
  clock +
  `
local deadline = redis.call('ZSCORE', KEYS[1], ARGV[2]); if not deadline or tonumber(deadline) <= now then return 0 end
redis.call('ZADD', KEYS[1], now+tonumber(ARGV[1]), ARGV[2]); redis.call('PEXPIRE', KEYS[1], ARGV[1]); return 1`;

/** Shared sliding windows and expiring slots. Unexpected Redis replies throw without exposing keys. */
export function createRedisAdmissionStore(client: AdmissionRedisClient): AdmissionStore {
  const run = async (script: string, key: string, arguments_: string[]) => {
    let reply: unknown;
    try {
      reply = await client.eval(script, { keys: [key], arguments: arguments_ });
    } catch {
      throw new Error('Admission store unavailable');
    }
    if (typeof reply !== 'number' || !Number.isSafeInteger(reply) || reply < 0)
      throw new Error('Invalid admission store reply');
    return reply;
  };
  return {
    async consume(key, maximum, duration) {
      positive(maximum);
      positive(duration);
      return run(consume, key, [String(duration), String(maximum), crypto.randomUUID()]);
    },
    async count(key, duration) {
      positive(duration);
      return run(count, key, [String(duration)]);
    },
    async acquire(key, maximum, duration) {
      positive(maximum);
      positive(duration);
      const identifier = crypto.randomUUID();
      const result = await run(acquire, key, [String(duration), String(maximum), identifier]);
      if (result > 1) throw new Error('Invalid admission store reply');
      return result === 1 ? identifier : null;
    },
    async renew(key, identifier, duration) {
      positive(duration);
      const result = await run(renew, key, [String(duration), identifier]);
      if (result > 1) throw new Error('Invalid admission store reply');
      return result === 1;
    },
    async release(key, identifier) {
      await run("return redis.call('ZREM', KEYS[1], ARGV[1])", key, [identifier]);
    },
  };
}

/** Report store failures without disclosing credentials, identifiers or connection details. */
export type AdmissionFailureObserver = (operation: keyof AdmissionStore) => void;

/** Internal observer boundary shared by protected-resource and issuer admission. */
export function observeAdmissionStore(
  store: AdmissionStore,
  report: AdmissionFailureObserver,
): AdmissionStore {
  async function execute<T>(operation: keyof AdmissionStore, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch {
      report(operation);
      throw new Error('Admission store unavailable');
    }
  }
  return {
    consume: (...arguments_) => execute('consume', () => store.consume(...arguments_)),
    count: (...arguments_) => execute('count', () => store.count(...arguments_)),
    acquire: (...arguments_) => execute('acquire', () => store.acquire(...arguments_)),
    renew: (...arguments_) => execute('renew', () => store.renew(...arguments_)),
    release: (...arguments_) => execute('release', () => store.release(...arguments_)),
  };
}
