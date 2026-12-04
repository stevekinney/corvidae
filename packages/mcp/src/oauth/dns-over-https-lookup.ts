import { isIPv4, isIPv6 } from 'node:net';
import type { DnsLookupAllFunction } from './safe-public-https-fetch.ts';

const defaultEndpoint = 'https://cloudflare-dns.com/dns-query';
const defaultTimeoutMilliseconds = 5_000;
const addressRecordType = 1;
const ipv6RecordType = 28;

export type DnsOverHttpsLookupOptions = {
  /**
   * The JSON DNS API endpoint, queried with `GET ?name=<host>&type=<A|AAAA>` and
   * `accept: application/dns-json`. Must be an `https:` URL. Defaults to Cloudflare's resolver.
   */
  endpoint?: string | URL;
  /** The `fetch` used for DNS queries. Defaults to the global `fetch`. */
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** Deadline for each lookup's pair of queries, in milliseconds. Defaults to 5,000. */
  timeoutMilliseconds?: number;
};

type AddressRecord = { address: string; family: 4 | 6 };

function parseAnswers(body: unknown): AddressRecord[] {
  if (typeof body !== 'object' || body === null) throw new Error('Invalid DNS response');
  const { Status: status, Answer: answers } = body as { Status?: unknown; Answer?: unknown };
  if (typeof status !== 'number') throw new Error('Invalid DNS response');
  if (status !== 0) throw new Error('DNS query failed');
  if (answers === undefined) return [];
  if (!Array.isArray(answers)) throw new Error('Invalid DNS response');

  const records: AddressRecord[] = [];
  for (const answer of answers as unknown[]) {
    if (typeof answer !== 'object' || answer === null) throw new Error('Invalid DNS response');
    const { type, data } = answer as { type?: unknown; data?: unknown };
    if (type === addressRecordType) {
      if (typeof data !== 'string' || !isIPv4(data)) throw new Error('Invalid DNS response');
      records.push({ address: data, family: 4 });
    } else if (type === ipv6RecordType) {
      if (typeof data !== 'string' || !isIPv6(data)) throw new Error('Invalid DNS response');
      records.push({ address: data, family: 6 });
    }
    // CNAME and every other record type carry no address to validate; skip them.
  }
  return records;
}

/**
 * Creates a lookup that resolves a hostname's complete address set over DNS-over-HTTPS, for
 * runtimes such as Cloudflare Workers where the system resolver cannot be trusted to report
 * every address. It sends one `A` and one `AAAA` query through the Web Fetch API, and returns
 * every `A` and `AAAA` answer from both. Any failed, malformed or timed-out query rejects the
 * whole lookup, so a failed query can never hide an address from the caller's SSRF check.
 *
 * The hostname is sent to the DNS endpoint's operator. Assign the result to
 * `clientMetadataDocumentFetch.lookupImpl`; on Workers it is already the default.
 */
export function createDnsOverHttpsLookup(
  options: DnsOverHttpsLookupOptions = {},
): DnsLookupAllFunction {
  const endpoint = new URL(options.endpoint ?? defaultEndpoint);
  if (endpoint.protocol !== 'https:') {
    throw new TypeError('The DNS-over-HTTPS endpoint must use https:');
  }
  const timeoutMilliseconds = options.timeoutMilliseconds ?? defaultTimeoutMilliseconds;

  return async (hostname) => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), timeoutMilliseconds);
    const aborted = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('DNS lookup aborted')), {
        once: true,
      });
    });
    aborted.catch(() => {});

    const query = async (type: 'A' | 'AAAA'): Promise<AddressRecord[]> => {
      const url = new URL(endpoint);
      url.searchParams.set('name', hostname);
      url.searchParams.set('type', type);
      const run = async () => {
        const response = await (options.fetchImpl ?? fetch)(url, {
          method: 'GET',
          headers: { accept: 'application/dns-json' },
          signal,
        });
        if (!response.ok) throw new Error('DNS query failed');
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new Error('Invalid DNS response');
        }
        return parseAnswers(body);
      };
      // A `fetchImpl` that ignores the signal must still not outlive the deadline.
      return Promise.race([run(), aborted]);
    };

    try {
      const [ipv4, ipv6] = await Promise.all([query('A'), query('AAAA')]);
      const records = [...ipv4, ...ipv6];
      if (records.length === 0) throw new Error('DNS lookup returned no addresses');
      return records;
    } finally {
      clearTimeout(timer);
      // Cancel the sibling query when one fails, and release the timer's signal either way.
      controller.abort();
    }
  };
}
