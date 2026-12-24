/**
 * Which push endpoints a request may go to: HTTPS, to a host that is public by its text. There is
 * no DNS lookup, so a public name that resolves to a private address is not caught here.
 *
 * The host is judged after URL parsing, which turns shortened, decimal, octal and hexadecimal IPv4
 * into dotted form. A runtime whose parser does not (a Worker on a compatibility date before
 * standard URL parsing) leaves a numeric host this module refuses.
 */

import { WebPushError } from './errors.ts';

/** IPv4 blocks that are not public: private, loopback, link-local and other special purposes. */
const RESERVED_IPV4: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  // Multicast, then the reserved block that ends in the broadcast address.
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

/** Refused along with every name under them: this machine, or a local or home network. */
const RESERVED_NAMES = ['localhost', 'local', 'localdomain', 'internal', 'home.arpa'];

/** The 32-bit value of a canonical dotted IPv4 address, or `undefined`. */
function ipv4Value(host: string): number | undefined {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part))) {
    return undefined;
  }
  const bytes = parts.map(Number);
  if (bytes.some((byte) => byte > 255)) return undefined;
  return bytes.reduce((value, byte) => value * 256 + byte, 0);
}

function isPublicIpv4(value: number): boolean {
  return !RESERVED_IPV4.some(([base, prefix]) => {
    const size = 2 ** (32 - prefix);
    return Math.floor(value / size) === Math.floor((ipv4Value(base) ?? 0) / size);
  });
}

/** The eight groups of an IPv6 address without its brackets, or `undefined`. */
function ipv6Groups(address: string): number[] | undefined {
  const halves = address.split('::');
  if (halves.length > 2) return undefined;
  const [head = [], tail = []] = halves.map((half) => (half === '' ? [] : half.split(':')));
  const groups = [...head, ...tail];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return undefined;
  const missing = 8 - groups.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
  return [...head, ...Array.from({ length: missing }, () => '0'), ...tail].map((group) =>
    Number.parseInt(group, 16),
  );
}

/**
 * Public means global unicast (`2000::/3`) outside the special blocks in it. That leaves out
 * loopback, unspecified, unique local, link-local, multicast, and IPv4 mapped or translated into
 * IPv6. `2001::/23` (which holds Teredo) and `2002::/16` (6to4) carry IPv4 addresses, so they are
 * refused whole.
 */
function isPublicIpv6(groups: readonly number[]): boolean {
  const [first = 0, second = 0] = groups;
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2001 && ((second & 0xfe00) === 0 || second === 0x0db8)) return false;
  if (first === 0x2002) return false;
  return !(first === 0x3fff && (second & 0xf000) === 0);
}

function isPublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    const groups = ipv6Groups(host.slice(1, -1));
    return groups !== undefined && isPublicIpv6(groups);
  }
  const name = host.endsWith('.') ? host.slice(0, -1) : host;
  if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(name)) return false;
  // A host whose last label is a number is an IPv4 address or nothing.
  if (/(^|\.)(\d+|0x[0-9a-f]*)$/.test(name)) {
    const value = ipv4Value(name);
    return value !== undefined && isPublicIpv4(value);
  }
  // A single label resolves only on a local network or through its search suffix.
  if (!name.includes('.')) return false;
  return !RESERVED_NAMES.some((reserved) => name === reserved || name.endsWith('.' + reserved));
}

function refused(reason: string): WebPushError {
  return new WebPushError('endpoint-refused', `The push endpoint ${reason}`);
}

/** The parsed endpoint, whose `href` is what gets fetched: the URL that was judged. */
export function parseEndpoint(endpoint: unknown): URL {
  if (typeof endpoint !== 'string') throw refused('is not a string');
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw refused('is not a URL');
  }
  if (url.protocol !== 'https:') throw refused('is not HTTPS');
  if (url.username !== '' || url.password !== '') throw refused('carries credentials');
  if (!isPublicHost(url.hostname)) throw refused('does not name a public host');
  return url;
}
