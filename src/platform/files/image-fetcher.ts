import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { matchesDeclaredType } from './file-signature.js';
import { MAX_FILE_BYTES } from './file-purposes.js';
import { UrlFetchFailed, UrlNotAllowed, isPublicAddress, parseImportUrl } from './url-fence.js';

/** An image the server fetched from an address a user typed (API design 18.4). */
export interface FetchedImage {
  bytes: Buffer;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** The names a host resolves to. */
export type Resolver = (host: string) => Promise<ResolvedAddress[]>;

export interface TransportResponse {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Buffer>;
  destroy(): void;
}

/** Sends one GET to the address that was checked, and answers before the body is read. */
export type Transport = (input: {
  url: URL;
  address: ResolvedAddress;
  signal: AbortSignal;
}) => Promise<TransportResponse>;

/**
 * Waits for `work` until `signal` aborts, then gives up with `UrlFetchFailed`. A lookup takes no signal and a stalled
 * body may never end, so the time allowed is raced against them rather than hoped for.
 */
function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new UrlFetchFailed());
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new UrlFetchFailed());
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Rule 3: redirects followed, each judged again from rule 1. */
export const MAX_REDIRECTS = 3;
/** Rule 4: the connect and total time. */
export const FETCH_TIMEOUT_MS = 5000;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const dnsResolver: Resolver = async (host) => {
  // An address written in the URL is its own answer; a name asks the resolver for all it has.
  const literal = isIP(host.replace(/^\[|\]$/g, ''));
  if (literal !== 0) return [{ address: host.replace(/^\[|\]$/g, ''), family: literal as 4 | 6 }];
  const found = await lookup(host, { all: true, verbatim: true });
  return found.map((entry) => ({ address: entry.address, family: entry.family as 4 | 6 }));
};

type LookupCallback = (error: null, address: string | ResolvedAddress[], family?: number) => void;

/**
 * The `lookup` of the connection: whatever name is asked for, the answer is the one address that was checked. `all: true`
 * asks for a list, a plain call for one address; both are answered.
 */
export function pinnedLookup(
  address: ResolvedAddress,
): (name: string, options: { all?: boolean }, callback: LookupCallback) => void {
  return (_name, options, callback) => {
    if (options.all) callback(null, [address]);
    else callback(null, address.address, address.family);
  };
}

/** The real send: TLS to the checked address, certificate and name checked as usual, no cookies, no credentials. */
export const httpsTransportOver =
  (send: typeof request): Transport =>
  ({ url, address, signal }) =>
    new Promise((resolve, reject) => {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const req = send(
        {
          host,
          port: 443,
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          agent: false,
          signal,
          // The connection goes to the address that was checked, so a second DNS answer cannot switch it.
          lookup: pinnedLookup(address),
          ...(isIP(host) === 0 ? { servername: host } : {}),
          headers: {
            accept: 'image/jpeg,image/png,image/webp',
            'user-agent': 'school-erp-image-import',
          },
        },
        (res) => {
          const headers: Record<string, string | undefined> = {};
          for (const [name, value] of Object.entries(res.headers)) {
            headers[name] = Array.isArray(value) ? value[0] : value;
          }
          resolve({
            status: res.statusCode ?? 0,
            headers,
            body: res as AsyncIterable<Buffer>,
            destroy: () => res.destroy(),
          });
        },
      );
      req.on('error', reject);
      req.end();
    });

export const httpsTransport = httpsTransportOver(request);

/**
 * Copies the image behind a URL a user typed (FIL-04, API design 18.4). It is the one place the server fetches an
 * address a user chose, so every rule of the fence is here: https only (rule 1), every address the host resolves to
 * public and the connection made to the checked address (rule 2), three redirects at most each judged again (rule 3),
 * a five-second total and a body cut at 5 MB (rule 4), and an image of a type whose first bytes match (rule 5).
 * Nothing says which check failed, only whether the address is not allowed or the fetch failed.
 */
export abstract class ImageFetcher {
  abstract fetch(rawUrl: string): Promise<FetchedImage>;
}

export class FenceImageFetcher extends ImageFetcher {
  constructor(
    private readonly resolve: Resolver = dnsResolver,
    private readonly send: Transport = httpsTransport,
    private readonly timeoutMs: number = FETCH_TIMEOUT_MS,
  ) {
    super();
  }

  async fetch(rawUrl: string): Promise<FetchedImage> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let url = parseImportUrl(rawUrl);
    for (let hop = 0; ; hop += 1) {
      const response = await this.once(url, signal);
      if (REDIRECTS.has(response.status)) {
        response.destroy();
        const location = response.headers['location'];
        if (hop >= MAX_REDIRECTS || !location) throw new UrlNotAllowed();
        url = parseImportUrl(this.resolveLocation(location, url));
        continue;
      }
      return this.read(response, signal);
    }
  }

  private resolveLocation(location: string, from: URL): string {
    try {
      return new URL(location, from).toString();
    } catch {
      throw new UrlNotAllowed();
    }
  }

  /** Rule 2 and the send of one hop. */
  private async once(url: URL, signal: AbortSignal): Promise<TransportResponse> {
    let addresses: ResolvedAddress[];
    try {
      addresses = await within(this.resolve(url.hostname), signal);
    } catch {
      throw new UrlFetchFailed();
    }
    if (addresses.length === 0) throw new UrlFetchFailed();
    if (!addresses.every((entry) => isPublicAddress(entry.address))) throw new UrlNotAllowed();
    try {
      return await within(this.send({ url, address: addresses[0]!, signal }), signal);
    } catch {
      throw new UrlFetchFailed();
    }
  }

  /** Rules 4 and 5: the body up to 5 MB, of a declared image type whose first bytes match. */
  private async read(response: TransportResponse, signal: AbortSignal): Promise<FetchedImage> {
    try {
      const declared = (response.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (response.status !== 200 || !IMAGE_TYPES.has(declared)) throw new UrlFetchFailed();
      const chunks: Buffer[] = [];
      await within(
        (async () => {
          let size = 0;
          for await (const chunk of response.body) {
            size += chunk.length;
            if (size > MAX_FILE_BYTES) throw new UrlFetchFailed();
            chunks.push(chunk);
          }
        })(),
        signal,
      );
      const bytes = Buffer.concat(chunks);
      if (bytes.length === 0 || !matchesDeclaredType(bytes, declared)) throw new UrlFetchFailed();
      return { bytes, contentType: declared as FetchedImage['contentType'] };
    } catch (error) {
      if (error instanceof UrlFetchFailed || error instanceof UrlNotAllowed) throw error;
      throw new UrlFetchFailed();
    } finally {
      response.destroy();
    }
  }
}
