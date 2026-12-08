import {
  FenceImageFetcher,
  MAX_REDIRECTS,
  httpsTransportOver,
  pinnedLookup,
  type ResolvedAddress,
  type Resolver,
  type Transport,
  type TransportResponse,
} from './image-fetcher.js';
import { UrlFetchFailed, UrlNotAllowed } from './url-fence.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const PUBLIC: ResolvedAddress = { address: '93.184.216.34', family: 4 };

const reply = (
  status: number,
  headers: Record<string, string>,
  body: Buffer | Buffer[],
): TransportResponse => ({
  status,
  headers,
  body: (async function* () {
    for (const chunk of Array.isArray(body) ? body : [body]) yield await Promise.resolve(chunk);
  })(),
  destroy: vi.fn<() => void>(),
});
const image = (bytes: Buffer = JPEG, type = 'image/jpeg') =>
  reply(200, { 'content-type': type }, bytes);

function fetcherFor(
  responses: (TransportResponse | Error)[],
  resolved: ResolvedAddress[] | Error = [PUBLIC],
  timeoutMs = 5000,
) {
  const resolve = vi.fn<Resolver>(() =>
    resolved instanceof Error ? Promise.reject(resolved) : Promise.resolve(resolved),
  );
  const queue = [...responses];
  const send = vi.fn<Transport>(() => {
    const next = queue.shift();
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next!);
  });
  return { fetcher: new FenceImageFetcher(resolve, send, timeoutMs), resolve, send };
}

const neverResolves: Resolver = () => new Promise(() => undefined);
const neverSends: Transport = () => new Promise(() => undefined);

const refusal = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
};

describe('FenceImageFetcher (API design 18.4)', () => {
  it('fetches an image and answers its bytes and declared type', async () => {
    const { fetcher, send } = fetcherFor([image()]);
    expect(await fetcher.fetch('https://example.com/a.jpg')).toEqual({
      bytes: JPEG,
      contentType: 'image/jpeg',
    });
    expect(send.mock.calls[0]![0]).toMatchObject({ address: PUBLIC });
    const png = fetcherFor([image(PNG, 'image/png; charset=binary')]);
    expect((await png.fetcher.fetch('https://example.com/a.png')).contentType).toBe('image/png');
  });

  it('is not allowed an address that breaks rule 1, and does not even look the host up', async () => {
    const { fetcher, resolve } = fetcherFor([image()]);
    for (const url of [
      'http://example.com/a.jpg',
      'https://u:p@example.com/a.jpg',
      'https://example.com:8443/a',
    ]) {
      expect(await refusal(fetcher.fetch(url))).toBeInstanceOf(UrlNotAllowed);
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('is not allowed a host with any address that is not public, and connects to nothing', async () => {
    for (const resolved of [
      [{ address: '127.0.0.1', family: 4 as const }],
      [{ address: '169.254.169.254', family: 4 as const }],
      [PUBLIC, { address: '10.0.0.5', family: 4 as const }],
      [{ address: '::1', family: 6 as const }],
      [{ address: '::ffff:192.168.0.1', family: 6 as const }],
    ]) {
      const { fetcher, send } = fetcherFor([image()], resolved);
      expect(await refusal(fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
        UrlNotAllowed,
      );
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('connects to the address it checked and to no other', async () => {
    const { fetcher, send, resolve } = fetcherFor(
      [image()],
      [PUBLIC, { address: '8.8.8.8', family: 4 }],
    );
    await fetcher.fetch('https://example.com/a.jpg');
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].address).toEqual(PUBLIC);
  });

  it('fails when the name does not resolve, resolves to nothing or cannot be reached', async () => {
    for (const setup of [
      fetcherFor([image()], new Error('ENOTFOUND')),
      fetcherFor([image()], []),
      fetcherFor([new Error('ECONNREFUSED')]),
    ]) {
      expect(await refusal(setup.fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
        UrlFetchFailed,
      );
    }
  });

  it('follows up to 3 redirects, judging each address again from rule 1', async () => {
    const hop = (to: string) => reply(302, { location: to }, Buffer.alloc(0));
    const ok = fetcherFor([
      hop('/b.jpg'),
      hop('https://cdn.example.com/c.jpg'),
      hop('/d.jpg'),
      image(),
    ]);
    expect((await ok.fetcher.fetch('https://example.com/a.jpg')).bytes).toEqual(JPEG);
    expect(ok.send.mock.calls.map((call) => call[0].url.toString())).toEqual([
      'https://example.com/a.jpg',
      'https://example.com/b.jpg',
      'https://cdn.example.com/c.jpg',
      'https://cdn.example.com/d.jpg',
    ]);
    expect(MAX_REDIRECTS).toBe(3);

    const four = fetcherFor([hop('/1'), hop('/2'), hop('/3'), hop('/4'), image()]);
    expect(await refusal(four.fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
      UrlNotAllowed,
    );

    const down = fetcherFor([hop('http://example.com/plain.jpg'), image()]);
    expect(await refusal(down.fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
      UrlNotAllowed,
    );

    const inward = reply(301, { location: 'https://internal.example.com/a.jpg' }, Buffer.alloc(0));
    const toInternal = fetcherFor([inward, image()]);
    toInternal.resolve.mockImplementation((host) =>
      Promise.resolve(
        host === 'internal.example.com' ? [{ address: '10.0.0.9', family: 4 }] : [PUBLIC],
      ),
    );
    expect(await refusal(toInternal.fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
      UrlNotAllowed,
    );
    expect(toInternal.send).toHaveBeenCalledTimes(1);

    const noWhere = fetcherFor([reply(302, {}, Buffer.alloc(0))]);
    expect(await refusal(noWhere.fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
      UrlNotAllowed,
    );
  });

  it('fails for an answer that is not 200, not an image type, or whose bytes are not that type', async () => {
    for (const response of [
      reply(404, { 'content-type': 'image/jpeg' }, JPEG),
      reply(500, {}, Buffer.alloc(0)),
      reply(200, { 'content-type': 'text/html' }, Buffer.from('<html>')),
      reply(200, { 'content-type': 'image/svg+xml' }, Buffer.from('<svg/>')),
      reply(200, {}, JPEG),
      reply(200, { 'content-type': 'image/png' }, JPEG),
      reply(200, { 'content-type': 'image/jpeg' }, Buffer.from('<html>not a picture</html>')),
      reply(200, { 'content-type': 'image/jpeg' }, Buffer.alloc(0)),
    ]) {
      const { fetcher } = fetcherFor([response]);
      expect(await refusal(fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
        UrlFetchFailed,
      );
    }
  });

  it('cuts the body at 5 MB and takes one of exactly 5 MB', async () => {
    const chunk = Buffer.concat([JPEG, Buffer.alloc(1_048_576 - JPEG.length)]);
    const rest = Buffer.alloc(1_048_576);
    const exact = fetcherFor([image(Buffer.concat([chunk, rest, rest, rest, rest]))]);
    expect((await exact.fetcher.fetch('https://example.com/a.jpg')).bytes.length).toBe(5_242_880);
    const over = reply(200, { 'content-type': 'image/jpeg' }, [
      chunk,
      rest,
      rest,
      rest,
      rest,
      Buffer.alloc(1),
    ]);
    const { fetcher } = fetcherFor([over]);
    expect(await refusal(fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
      UrlFetchFailed,
    );
    expect(over.destroy).toHaveBeenCalled();
  });

  it('fails when the body takes longer than the time allowed', async () => {
    const slow: TransportResponse = {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: (async function* () {
        yield await Promise.resolve(JPEG);
        await new Promise((resolve) => setTimeout(resolve, 60));
        yield await Promise.resolve(JPEG);
      })(),
      destroy: vi.fn<() => void>(),
    };
    const { fetcher } = fetcherFor([slow], [PUBLIC], 20);
    expect(await refusal(fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
      UrlFetchFailed,
    );
  });

  it('gives up on a lookup that never answers when the time allowed is over', async () => {
    const send = vi.fn<Transport>();
    const fetcher = new FenceImageFetcher(neverResolves, send, 50);
    const outcome = await Promise.race([
      refusal(fetcher.fetch('https://example.com/a.jpg')),
      new Promise((done) => setTimeout(() => done('still waiting'), 1000)),
    ]);
    expect(outcome).toBeInstanceOf(UrlFetchFailed);
    expect(send).not.toHaveBeenCalled();
  });

  it('gives up on a send that never answers, and on a body that stalls, when the time is over', async () => {
    const noSend = new FenceImageFetcher(() => Promise.resolve([PUBLIC]), neverSends, 50);
    expect(await refusal(noSend.fetch('https://example.com/a.jpg'))).toBeInstanceOf(UrlFetchFailed);
    const stalled: TransportResponse = {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: (async function* () {
        yield await Promise.resolve(JPEG);
        await new Promise(() => undefined);
      })(),
      destroy: vi.fn<() => void>(),
    };
    const { fetcher } = fetcherFor([stalled], [PUBLIC], 50);
    expect(await refusal(fetcher.fetch('https://example.com/a.jpg'))).toBeInstanceOf(
      UrlFetchFailed,
    );
    expect(stalled.destroy).toHaveBeenCalled();
  });

  it('sends no body, cookie or credential of its own: it hands the transport the address and the signal only', async () => {
    const { fetcher, send } = fetcherFor([image()]);
    await fetcher.fetch('https://example.com/a.jpg');
    expect(Object.keys(send.mock.calls[0]![0]).toSorted()).toEqual(['address', 'signal', 'url']);
  });
});

type LookupAnswer = (error: null, address: string | ResolvedAddress[], family?: number) => void;

describe('the connection to the checked address', () => {
  const address: ResolvedAddress = { address: '93.184.216.34', family: 4 };

  it('answers the checked address for any name, as a list for `all` and as one address otherwise', () => {
    const lookup = pinnedLookup(address);
    const plain = vi.fn<LookupAnswer>();
    lookup('attacker.example', {}, plain);
    expect(plain).toHaveBeenCalledExactlyOnceWith(null, '93.184.216.34', 4);
    const all = vi.fn<LookupAnswer>();
    lookup('attacker.example', { all: true }, all);
    expect(all).toHaveBeenCalledExactlyOnceWith(null, [address]);
  });

  it('is what the real transport connects with', async () => {
    const captured: { lookup?: unknown } = {};
    const request = ((options: { lookup?: unknown }) => {
      captured.lookup = options.lookup;
      throw new Error('stop before any network');
    }) as never;
    await expect(
      httpsTransportOver(request)({
        url: new URL('https://example.com/a.jpg'),
        address,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('stop before any network');
    const answered = vi.fn<LookupAnswer>();
    (captured.lookup as ReturnType<typeof pinnedLookup>)('example.com', { all: true }, answered);
    expect(answered).toHaveBeenCalledExactlyOnceWith(null, [address]);
  });
});
