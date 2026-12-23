import request from 'supertest';
import {
  AccessTokenVerifier,
  type Principal,
} from '../../src/common/auth/access-token-verifier.js';
import { RoleCode } from '../../src/common/auth/roles.js';
import { PERSON_RATE_WINDOWS } from '../../src/common/http/person-rate-limiter.js';
import { FixtureModule } from '../support/fixture.module.js';
import { createTestApp, type TestApp } from '../support/test-app.js';

/** `person-<n>` signs in Super Admin person n; anything else is refused. */
class PeopleVerifier extends AccessTokenVerifier {
  verify(token: string): Promise<Principal> {
    const match = /^person-(\d)$/.exec(token);
    if (!match) return Promise.reject(new Error('bad token'));
    return Promise.resolve({
      personId: `0192f6a1-7c40-7e21-8b55-00000000000${match[1]}`,
      sessionId: `0192f6a1-7c40-7e21-8b55-00000000010${match[1]}`,
      roleCode: RoleCode.SuperAdmin,
      societyId: null,
      clientType: 'console',
      viaSupportAccess: false,
      displayName: null,
    });
  }
}

describe('per-user rate limit (API design 18.1)', () => {
  let t: TestApp;
  let http: ReturnType<TestApp['app']['getHttpServer']>;

  beforeAll(async () => {
    t = await createTestApp({
      imports: [FixtureModule],
      verifier: new PeopleVerifier(),
      personRateLimits: PERSON_RATE_WINDOWS,
    });
    http = t.app.getHttpServer();
  });

  afterAll(async () => {
    await t.close();
  });

  const adminOnly = (token: string) =>
    request(http).get('/v1/fixtures/admin-only').set('Authorization', `Bearer ${token}`);

  it('lets a screen opening with 25 calls at once through', async () => {
    const answers = await Promise.all(Array.from({ length: 25 }, () => adminOnly('person-4')));
    expect(answers.map((answer) => answer.status)).toEqual(Array.from({ length: 25 }, () => 200));
  });

  it('answers the 41st call of a person in one second with 429 RATE_LIMITED and Retry-After', async () => {
    for (let i = 0; i < 40; i++) await adminOnly('person-1').expect(200);
    const refused = await adminOnly('person-1').expect(429);
    expect(refused.body).toMatchObject({ success: false, code: 'RATE_LIMITED' });
    expect(refused.headers['retry-after']).toBe('1');

    // Another person is counted apart.
    await adminOnly('person-2').expect(200);

    t.clock.advance(1000);
    await adminOnly('person-1').expect(200);
  });

  it('counts no call that was not signed in: public calls and refused tokens', async () => {
    for (let i = 0; i < 10; i++) await request(http).get('/v1/fixtures/plain').expect(200);
    for (let i = 0; i < 5; i++) await adminOnly('not-a-person').expect(401);
    t.clock.advance(1000);
    for (let i = 0; i < 40; i++) await adminOnly('person-3').expect(200);
  });
});
