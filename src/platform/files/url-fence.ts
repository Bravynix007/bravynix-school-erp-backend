import { BlockList, isIP } from 'node:net';

/** The URL breaks rules 1 to 3 of API design 18.4: 422 `URL_NOT_ALLOWED`, without saying which. */
export class UrlNotAllowed extends Error {}

/** The address was allowed but the fetch failed rules 4 and 5 of API design 18.4: 422 `URL_FETCH_FAILED`. */
export class UrlFetchFailed extends Error {}

export const MAX_URL_LENGTH = 2048;

/**
 * Rule 1 of API design 18.4: `https` only, port 443, no user name or password, at most 2,048 characters. The address
 * is judged on its own later (rule 2).
 */
export function parseImportUrl(raw: string): URL {
  if (raw.length > MAX_URL_LENGTH) throw new UrlNotAllowed();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlNotAllowed();
  }
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    (url.port !== '' && url.port !== '443') ||
    url.hostname === ''
  ) {
    throw new UrlNotAllowed();
  }
  return url;
}

const refused = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including the cloud metadata address
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and the broadcast address
] as const) {
  refused.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b::', 96], // NAT64: reaches whatever the IPv4 side does
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: carries an IPv4 address
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  refused.addSubnet(network, prefix, 'ipv6');
}

/** The IPv4 address an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) stands for, or null. */
function mappedIpv4(address: string): string | null {
  // The URL parser writes every IPv6 address in one compressed form, with an embedded IPv4 part as two hex groups.
  let host: string;
  try {
    host = new URL(`https://[${address}]/`).hostname;
  } catch {
    return null;
  }
  const match = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(host);
  if (!match) return null;
  const high = Number.parseInt(match[1]!, 16);
  const low = Number.parseInt(match[2]!, 16);
  return `${String(high >> 8)}.${String(high & 255)}.${String(low >> 8)}.${String(low & 255)}`;
}

/**
 * Rule 2 of API design 18.4: whether an address is one a public server has. Loopback, private, link-local, carrier-grade
 * NAT, multicast and their IPv6 equivalents are not, and nor is anything that is no address at all.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !refused.check(address, 'ipv4');
  if (family === 6) {
    const mapped = mappedIpv4(address);
    if (mapped !== null) return isPublicAddress(mapped);
    return !refused.check(address, 'ipv6');
  }
  return false;
}
