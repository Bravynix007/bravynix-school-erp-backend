import type { ExecutionContext } from '@nestjs/common';
import { AppVersionGuard, isOlderThan, isReadableVersion } from './app-version.guard.js';
import type { MinimumAppVersions } from './minimum-app-versions.js';

describe('isOlderThan', () => {
  it.each([
    ['1.4.2', '1.4.3', true],
    ['1.4.3', '1.4.3', false],
    ['1.10.0', '1.9.9', false],
    ['0.9.9', '1.0.0', true],
    ['2.0.0', '1.99.99', false],
    ['1.4.2+57', '1.4.2', false],
  ])('%s older than %s is %s', (version, minimum, expected) => {
    expect(isOlderThan(version, minimum)).toBe(expected);
  });

  it('never blocks on a version it cannot read', () => {
    expect(isOlderThan('dev', '1.0.0')).toBe(false);
  });
});

describe('isReadableVersion', () => {
  it.each([
    ['1.4.2', true],
    ['1.4.2+57', true],
    ['1.2', false],
    ['abc', false],
    ['', false],
  ])('%s is readable: %s', (version, expected) => {
    expect(isReadableVersion(version)).toBe(expected);
  });
});

describe('AppVersionGuard', () => {
  const versions = {
    find: vi.fn<MinimumAppVersions['find']>((platform) =>
      Promise.resolve(
        platform === 1
          ? { minimumVersion: '1.4.0', updateUrl: 'https://downloads.example/app.apk' }
          : null,
      ),
    ),
  };
  const guard = new AppVersionGuard(versions);

  function call(headers: Record<string, string>) {
    const request = { header: (name: string) => headers[name.toLowerCase()] };
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    return guard.canActivate(context);
  }

  beforeEach(() => vi.clearAllMocks());

  it('lets a current build through', async () => {
    await expect(call({ 'x-app-platform': 'android', 'x-app-version': '1.4.0+12' })).resolves.toBe(
      true,
    );
  });

  it.each(['1.3.9', '1.2', 'abc'])('answers 426 with the link to version %s', async (version) => {
    await expect(
      call({ 'x-app-platform': 'Android', 'x-app-version': version }),
    ).rejects.toMatchObject({
      status: 426,
      code: 'APP_UPDATE_REQUIRED',
      options: {
        details: { storeUrl: 'https://downloads.example/app.apk', minimumVersion: '1.4.0' },
      },
    });
  });

  it('lets any version through a platform with no forced update', async () => {
    await expect(call({ 'x-app-platform': 'ios', 'x-app-version': '0.0.1' })).resolves.toBe(true);
    expect(versions.find).toHaveBeenCalledWith(2);
  });

  it.each<[string, Record<string, string>]>([
    ['without the mobile headers (the console)', {}],
    ['from a platform it does not know', { 'x-app-platform': 'web', 'x-app-version': '0.1.0' }],
  ])('asks nothing of a call %s', async (_name, headers) => {
    await expect(call(headers)).resolves.toBe(true);
    expect(versions.find).not.toHaveBeenCalled();
  });
});
