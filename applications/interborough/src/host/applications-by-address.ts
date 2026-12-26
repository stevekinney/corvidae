/**
 * A Velveteen application answers at one public origin, and the host answers at two addresses: its
 * loopback listener, and the HTTPS address of shared browser sign-in. So each application the host
 * serves is opened once per address. Hosted mode has only its own address.
 */

/** The addresses besides the loopback listener. At most one of the two is configured. */
export type HostAddresses = {
  /** Hosted mode's public origin. When it is set, there is no loopback application. */
  readonly hosted?: string | undefined;
  /** Shared browser sign-in's HTTPS address, served beside the loopback one. */
  readonly shared?:
    | {
        readonly origin: string;
        matches(request: Request): boolean;
        /** The request as the shared address received it, behind whatever ends HTTPS. */
        publicRequest(request: Request): Request;
      }
    | undefined;
};

type Opened = {
  fetch(request: Request): Response | Promise<Response>;
  refresh?(): Promise<void>;
  dispose(): Promise<void>;
};

/**
 * Opens the application once for each address and sends each request to the one that owns its host.
 * The external application opens at once, and the loopback one when `listen` is given the port. A
 * request that arrives before that waits for it.
 */
export async function openAtAddresses<Application extends Opened>(
  open: (publicOrigin: string) => Promise<Application>,
  { hosted, shared }: HostAddresses,
) {
  const externalOrigin = hosted ?? shared?.origin;
  const external = externalOrigin === undefined ? undefined : await open(externalOrigin);
  // The loopback port is known only once the listener is bound, so this one opens afterwards.
  const loopback = Promise.withResolvers<Application | undefined>();
  loopback.promise.catch(() => {});
  // Hosted mode never opens one, so `refresh` and `dispose` have nothing to wait for.
  if (hosted !== undefined) loopback.resolve(undefined);
  const opened = async () => {
    const local = await loopback.promise.catch(() => undefined);
    return [external, local].filter((application) => application !== undefined);
  };
  return {
    /** Open the loopback application, once the listener has its port. */
    async listen(port: number): Promise<void> {
      if (hosted !== undefined) return;
      loopback.resolve(open(new URL(`http://127.0.0.1:${port}`).origin));
      await loopback.promise;
    },
    async fetch(request: Request): Promise<Response> {
      if (external !== undefined && hosted !== undefined) return external.fetch(request);
      if (external !== undefined && shared?.matches(request))
        return external.fetch(shared.publicRequest(request));
      const local = await loopback.promise;
      if (local === undefined) return new Response('The host is stopping.', { status: 503 });
      return local.fetch(request);
    },
    async refresh(): Promise<void> {
      const applications = await opened();
      await Promise.all(applications.map(async (application) => application.refresh?.()));
    },
    async dispose(): Promise<void> {
      // Settles a host that stops before it listens; after `listen` this changes nothing.
      loopback.resolve(undefined);
      const applications = await opened();
      const results = await Promise.allSettled(
        applications.map((application) => application.dispose()),
      );
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason as unknown] : [],
      );
      if (failures.length) throw new AggregateError(failures, 'Application disposal failed');
    },
  };
}
