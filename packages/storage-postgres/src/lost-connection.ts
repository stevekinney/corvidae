import { type PostgresPool, type PostgresPoolClient } from '@lostgradient/storage/sql';

/**
 * The error of a `PostgresStorage` operation that had no connection to the server, or lost it. A
 * read did not answer. A write did not land, except one whose connection was lost before the server
 * could answer it: that one may have.
 */
class StorageUnavailableError extends Error {
  /** What a caller tells this error by. */
  readonly code = 'STORAGE_UNAVAILABLE' as const;

  constructor(cause: Error) {
    super(`PostgreSQL could not be reached: ${cause.message || codeOf(cause)}`, { cause });
    this.name = 'StorageUnavailableError';
  }
}

/**
 * The codes of a connection that was refused or lost: PostgreSQL's connection exceptions (08), a
 * backend ended by the server or a server not ready for one (57P), no connection left (53300), and
 * the socket's own. `08P01`, a protocol violation, and `57P04`, a dropped database, are mistakes
 * that another connection would not mend. `25P04`, a transaction that ran past
 * `transaction_timeout`, keeps its own code too: the limit is the operator's, and a write can have
 * landed. The server stops that timer just before it records the commit, and a timer that ran out
 * a moment earlier is acted on just after it.
 */
const LOST_CONNECTION_CODES: ReadonlySet<string> = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '57P01',
  '57P02',
  '57P03',
  '57P05',
  '53300',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
]);

/** What `pg` and `pg-pool` say of a connection they lost or never got, in errors with no code. */
const LOST_CONNECTION_MESSAGES: ReadonlySet<string> = new Set([
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
  'Client has encountered a connection error and is not queryable',
  'timeout exceeded when trying to connect',
]);

function codeOf(error: Error): string | undefined {
  const code: unknown = Reflect.get(error, 'code');
  return typeof code === 'string' ? code : undefined;
}

function isLostConnection(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  const code = codeOf(error);
  return code === undefined
    ? LOST_CONNECTION_MESSAGES.has(error.message)
    : LOST_CONNECTION_CODES.has(code);
}

/** Runs `work`, with an error that says the connection is gone reported as one of the store. */
async function reported<T>(work: () => Promise<T>, onLost?: (error: Error) => void): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isLostConnection(error)) throw error;
    onLost?.(error);
    throw new StorageUnavailableError(error);
  }
}

/** The part of a `pg` client that tells of a socket that closed. */
interface ErrorSource {
  on(event: 'error', listener: () => void): unknown;
  off(event: 'error', listener: () => void): unknown;
}

function isErrorSource(client: object): client is ErrorSource {
  return (
    typeof Reflect.get(client, 'on') === 'function' &&
    typeof Reflect.get(client, 'off') === 'function'
  );
}

const ignore = (): void => undefined;

/**
 * A connection held for one transaction. While it is held the pool leaves its `error` event to
 * whoever holds it, and with no listener a socket that closes would end the process: the statement
 * under way fails with the same error, so the event itself has nothing to add. A connection that
 * was lost is handed back with its error, which closes it: returned without one, it could be given
 * to the next transaction before its socket has closed.
 */
function heldClient(client: PostgresPoolClient): PostgresPoolClient {
  const source = isErrorSource(client) ? client : undefined;
  source?.on('error', ignore);
  let lost: Error | undefined;
  // `pg` takes the error a connection is given back with, which `PostgresPoolClient` leaves out.
  const held: { release(error?: Error): void } = client;
  return {
    query: (sql, parameters) =>
      reported(
        () => client.query(sql, parameters),
        (error) => {
          lost ??= error;
        },
      ),
    release() {
      if (lost === undefined) source?.off('error', ignore);
      held.release(lost);
    },
  };
}

/**
 * `pool`, with a lost or refused connection reported with the code `STORAGE_UNAVAILABLE` and the
 * driver's error as its cause. Any other error is left as it is. Nothing is tried again here: only
 * the caller knows whether a write whose answer was lost may be repeated.
 */
export function reportingLostConnections(pool: PostgresPool): PostgresPool {
  return {
    query: (sql, parameters) => reported(() => pool.query(sql, parameters)),
    connect: async () => heldClient(await reported(() => pool.connect())),
    end: () => pool.end(),
  };
}
