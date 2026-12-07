import { UrlNotAllowed, isPublicAddress, parseImportUrl } from './url-fence.js';

describe('parseImportUrl (API design 18.4 rule 1)', () => {
  it('takes an https address on the usual port', () => {
    expect(parseImportUrl('https://example.com/a/b.jpg?x=1').hostname).toBe('example.com');
    expect(parseImportUrl('https://example.com:443/b.png').port).toBe('');
  });

  it.each([
    'http://example.com/a.jpg',
    'ftp://example.com/a.jpg',
    'file:///etc/passwd',
    'https://user@example.com/a.jpg',
    'https://user:secret@example.com/a.jpg',
    'https://example.com:8443/a.jpg',
    'https://example.com:80/a.jpg',
    'not a url',
    '',
    '//example.com/a.jpg',
    'javascript:alert(1)',
  ])('refuses %s', (raw) => {
    expect(() => parseImportUrl(raw)).toThrow(UrlNotAllowed);
  });

  it('refuses an address of more than 2,048 characters and takes one of exactly 2,048', () => {
    const base = 'https://example.com/';
    expect(() => parseImportUrl(base + 'a'.repeat(2048 - base.length + 1))).toThrow(UrlNotAllowed);
    expect(parseImportUrl(base + 'a'.repeat(2048 - base.length)).hostname).toBe('example.com');
  });
});

describe('isPublicAddress (rule 2)', () => {
  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888'])(
    'takes the public address %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '100.127.255.255',
    '224.0.0.1',
    '239.255.255.255',
    '255.255.255.255',
    '240.0.0.1',
    '198.18.0.1',
    '::',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::1',
    '::10.0.0.1',
    '64:ff9b:1::1',
    'fec0::1',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  // The block list applies its IPv4 ranges to the mapped form itself, so no helper of ours is needed for it.
  it('judges an IPv4-mapped IPv6 address by the IPv4 address in it', () => {
    expect(isPublicAddress('::ffff:127.0.0.1')).toBe(false);
    expect(isPublicAddress('::ffff:10.1.2.3')).toBe(false);
    expect(isPublicAddress('::ffff:169.254.169.254')).toBe(false);
    expect(isPublicAddress('::ffff:7f00:1')).toBe(false);
    expect(isPublicAddress('::ffff:8.8.8.8')).toBe(true);
  });

  it('takes the neighbours of a refused range', () => {
    expect(isPublicAddress('172.15.255.255')).toBe(true);
    expect(isPublicAddress('172.32.0.1')).toBe(true);
    expect(isPublicAddress('100.63.255.255')).toBe(true);
    expect(isPublicAddress('100.128.0.1')).toBe(true);
    expect(isPublicAddress('169.253.1.1')).toBe(true);
    expect(isPublicAddress('223.255.255.255')).toBe(true);
  });

  it('refuses what is no address', () => {
    for (const text of ['', 'localhost', 'example.com', '999.1.1.1', '1.2.3', '1.2.3.4.5']) {
      expect(isPublicAddress(text)).toBe(false);
    }
  });
});
