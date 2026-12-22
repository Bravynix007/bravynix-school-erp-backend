import { readFileSync } from 'node:fs';
import { parseEnv, PUBLISHED_IDENTITY_KEYS } from './env.schema.js';

const ENCRYPTION = Buffer.alloc(32, 3).toString('base64');
const HMAC = Buffer.alloc(32, 5).toString('base64');
const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  IDENTITY_ENCRYPTION_KEY: ENCRYPTION,
  IDENTITY_HMAC_KEY: HMAC,
};
const SECRET = 'unit-test-secret-not-used-anywhere-0123456789';
const KEY = Buffer.alloc(32, 9).toString('base64');
/** What a deployed environment sets for the assistant: the fake driver is refused there. */
const AI = { AI_DRIVER: 'gemini', GEMINI_API_KEY: 'unit-test-key-not-real' };
const R2 = {
  R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
  R2_ACCESS_KEY_ID: 'access-key',
  R2_SECRET_ACCESS_KEY: 'secret-key',
  R2_BUCKET: 'bucket',
  R2_PUBLIC_BASE_URL: 'https://cdn.example.test',
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv({ ...base });
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.EMAIL_DRIVER).toBe('log');
    expect(env.CORS_ORIGINS).toEqual([]);
    expect(env.OPENAPI_UI).toBe(false);
    expect(env.AI_DAILY_QUESTION_LIMIT).toBe(20);
  });

  it('reads the daily question limit of the assistant and refuses one out of range', () => {
    expect(parseEnv({ ...base, AI_DAILY_QUESTION_LIMIT: '35' }).AI_DAILY_QUESTION_LIMIT).toBe(35);
    expect(() => parseEnv({ ...base, AI_DAILY_QUESTION_LIMIT: '0' })).toThrow(
      /AI_DAILY_QUESTION_LIMIT/,
    );
  });

  it('leaves the first-Super-Admin token unset by default, and refuses a short one', () => {
    expect(parseEnv({ ...base }).BOOTSTRAP_TOKEN).toBeUndefined();
    expect(parseEnv({ ...base, BOOTSTRAP_TOKEN: SECRET }).BOOTSTRAP_TOKEN).toBe(SECRET);
    expect(() => parseEnv({ ...base, BOOTSTRAP_TOKEN: 'short' })).toThrow(/BOOTSTRAP_TOKEN/);
  });

  it('splits CORS origins', () => {
    const env = parseEnv({ ...base, CORS_ORIGINS: 'https://a.test, https://b.test,' });
    expect(env.CORS_ORIGINS).toEqual(['https://a.test', 'https://b.test']);
  });

  it('refuses to start without a database URL', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('needs SMTP_URL for the smtp driver', () => {
    expect(() => parseEnv({ ...base, EMAIL_DRIVER: 'smtp' })).toThrow(/SMTP_URL/);
  });

  it('refuses the memory and log email drivers when deployed', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'production', EMAIL_DRIVER: 'memory' })).toThrow(
      /EMAIL_DRIVER/,
    );
    expect(() => parseEnv({ ...base, NODE_ENV: 'staging' })).toThrow(/EMAIL_DRIVER/);
  });

  it('needs every R2 setting for the r2 store, and names the one that is missing', () => {
    expect(parseEnv({ ...base, STORAGE_DRIVER: 'r2', ...R2 }).R2_BUCKET).toBe('bucket');
    for (const name of Object.keys(R2)) {
      expect(() => parseEnv({ ...base, STORAGE_DRIVER: 'r2', ...R2, [name]: undefined })).toThrow(
        new RegExp(name),
      );
    }
    expect(parseEnv({ ...base }).R2_BUCKET).toBeUndefined();
  });

  it('sends no push by default, and needs the service account for the firebase driver', () => {
    expect(parseEnv({ ...base }).PUSH_DRIVER).toBe('log');
    expect(() => parseEnv({ ...base, PUSH_DRIVER: 'firebase' })).toThrow(
      /FIREBASE_SERVICE_ACCOUNT_JSON/,
    );
    expect(
      parseEnv({ ...base, PUSH_DRIVER: 'firebase', FIREBASE_SERVICE_ACCOUNT_FILE: '/k.json' })
        .PUSH_DRIVER,
    ).toBe('firebase');
    expect(
      parseEnv({ ...base, PUSH_DRIVER: 'firebase', FIREBASE_SERVICE_ACCOUNT_JSON: '{}' })
        .PUSH_DRIVER,
    ).toBe('firebase');
  });

  it('refuses the log push driver when deployed', () => {
    for (const NODE_ENV of ['staging', 'production']) {
      expect(() =>
        parseEnv({ ...base, NODE_ENV, EMAIL_DRIVER: 'smtp', SMTP_URL: 'smtp://x' }),
      ).toThrow(/PUSH_DRIVER/);
    }
  });

  it('refuses the OpenAPI UI in production', () => {
    expect(() =>
      parseEnv({
        ...base,
        NODE_ENV: 'production',
        EMAIL_DRIVER: 'smtp',
        PUSH_DRIVER: 'firebase',
        ...AI,
        FIREBASE_SERVICE_ACCOUNT_FILE: '/run/secrets/firebase.json',
        SMTP_URL: 'smtp://x',
        OPENAPI_UI: 'true',
      }),
    ).toThrow(/OPENAPI_UI/);
  });

  it('needs a real sender address when deployed', () => {
    const deployed = {
      ...base,
      NODE_ENV: 'staging',
      EMAIL_DRIVER: 'smtp',
      PUSH_DRIVER: 'firebase',
      ...AI,
      FIREBASE_SERVICE_ACCOUNT_FILE: '/run/secrets/firebase.json',
      STORAGE_DRIVER: 'r2',
      ...R2,
      SMTP_URL: 'smtp://x',
      OTP_HMAC_SECRET: SECRET,
      JWT_SIGNING_KEY: 'pem',
      MFA_ENCRYPTION_KEY: KEY,
    };
    expect(() => parseEnv(deployed)).toThrow(/EMAIL_FROM/);
    for (const bad of ['', 'no-reply', 'BravyNix <no-reply@bravynix>', 'a b@bravynix.in']) {
      expect(() => parseEnv({ ...deployed, EMAIL_FROM: bad })).toThrow(/EMAIL_FROM/);
    }
    for (const good of ['BravyNix <no-reply@bravynix.in>', 'no-reply@mail.bravynix.in']) {
      expect(parseEnv({ ...deployed, EMAIL_FROM: good }).EMAIL_FROM).toBe(good);
    }
  });

  it('refuses the local file store when deployed, and accepts the production one', () => {
    const deployed = {
      ...base,
      NODE_ENV: 'staging',
      EMAIL_DRIVER: 'smtp',
      PUSH_DRIVER: 'firebase',
      ...AI,
      FIREBASE_SERVICE_ACCOUNT_FILE: '/run/secrets/firebase.json',
      SMTP_URL: 'smtp://x',
      EMAIL_FROM: 'BravyNix <no-reply@bravynix.in>',
      OTP_HMAC_SECRET: 'x'.repeat(32),
      JWT_SIGNING_KEY: 'pem',
      MFA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    };
    expect(parseEnv(base).STORAGE_DRIVER).toBe('local');
    for (const NODE_ENV of ['staging', 'production']) {
      expect(() => parseEnv({ ...deployed, NODE_ENV })).toThrow(/STORAGE_DRIVER/);
      expect(() => parseEnv({ ...deployed, NODE_ENV, STORAGE_DRIVER: 'local' })).toThrow(
        /STORAGE_DRIVER/,
      );
      expect(parseEnv({ ...deployed, NODE_ENV, STORAGE_DRIVER: 'r2', ...R2 }).STORAGE_DRIVER).toBe(
        'r2',
      );
    }
    expect(() => parseEnv({ ...base, STORAGE_DRIVER: 's3' })).toThrow(/STORAGE_DRIVER/);
  });

  it('refuses an r2.dev public address when deployed, unless the public images have a bucket of their own', () => {
    const deployed = {
      ...base,
      EMAIL_DRIVER: 'smtp',
      PUSH_DRIVER: 'firebase',
      ...AI,
      FIREBASE_SERVICE_ACCOUNT_FILE: '/run/secrets/firebase.json',
      SMTP_URL: 'smtp://x',
      EMAIL_FROM: 'BravyNix <no-reply@bravynix.in>',
      OTP_HMAC_SECRET: 'x'.repeat(32),
      JWT_SIGNING_KEY: 'pem',
      MFA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    };
    const open = { ...R2, R2_PUBLIC_BASE_URL: 'https://pub-abc123.r2.dev' };
    for (const NODE_ENV of ['staging', 'production']) {
      const deployedR2 = { ...deployed, NODE_ENV, STORAGE_DRIVER: 'r2', ...open };
      expect(() => parseEnv(deployedR2)).toThrow(/R2_PUBLIC_BASE_URL/);
      expect(() => parseEnv({ ...deployedR2, R2_PUBLIC_BUCKET: 'bucket' })).toThrow(
        /R2_PUBLIC_BASE_URL/,
      );
      expect(parseEnv({ ...deployedR2, R2_PUBLIC_BUCKET: 'images' }).R2_PUBLIC_BUCKET).toBe(
        'images',
      );
      expect(
        parseEnv({ ...deployedR2, R2_PUBLIC_BASE_URL: 'https://files.bravynix.in' }),
      ).toBeTruthy();
    }
    // A value that is no address names its own setting, not a bare TypeError.
    expect(() =>
      parseEnv({
        ...deployed,
        NODE_ENV: 'production',
        STORAGE_DRIVER: 'r2',
        ...R2,
        R2_PUBLIC_BASE_URL: 'not a url',
      }),
    ).toThrow(/R2_PUBLIC_BASE_URL/);
    // Development may use it: the shared dev bucket holds made-up data only.
    expect(parseEnv({ ...base, STORAGE_DRIVER: 'r2', ...open }).R2_PUBLIC_BASE_URL).toBe(
      'https://pub-abc123.r2.dev',
    );
  });

  it('needs both Aadhaar keys, 32 bytes each and different, in every environment', () => {
    const { IDENTITY_ENCRYPTION_KEY, IDENTITY_HMAC_KEY: _hmac, ...bare } = base;
    expect(() => parseEnv(bare)).toThrow(/IDENTITY_ENCRYPTION_KEY/);
    expect(() => parseEnv({ ...bare, IDENTITY_ENCRYPTION_KEY })).toThrow(/IDENTITY_HMAC_KEY/);
    expect(() => parseEnv({ ...base, IDENTITY_HMAC_KEY: 'c2hvcnQ=' })).toThrow(/IDENTITY_HMAC_KEY/);
    expect(() => parseEnv({ ...base, IDENTITY_HMAC_KEY: ENCRYPTION })).toThrow(/IDENTITY_HMAC_KEY/);
    expect(parseEnv(base).IDENTITY_HMAC_KEY).toBe(HMAC);
  });

  it.each(['staging', 'production'])(
    'refuses the Aadhaar keys published in the repository in %s',
    (NODE_ENV) => {
      const deployed = {
        ...base,
        NODE_ENV,
        EMAIL_DRIVER: 'smtp',
        PUSH_DRIVER: 'firebase',
        ...AI,
        FIREBASE_SERVICE_ACCOUNT_FILE: '/run/secrets/firebase.json',
        STORAGE_DRIVER: 'r2',
        ...R2,
        ...R2,
        SMTP_URL: 'smtp://x',
        EMAIL_FROM: 'BravyNix <no-reply@bravynix.in>',
        OTP_HMAC_SECRET: SECRET,
        JWT_SIGNING_KEY: 'pem',
        MFA_ENCRYPTION_KEY: KEY,
      };
      expect(parseEnv(deployed).IDENTITY_HMAC_KEY).toBe(HMAC);
      for (const published of PUBLISHED_IDENTITY_KEYS) {
        expect(() => parseEnv({ ...deployed, IDENTITY_ENCRYPTION_KEY: published })).toThrow(
          /IDENTITY_ENCRYPTION_KEY/,
        );
        expect(() => parseEnv({ ...deployed, IDENTITY_HMAC_KEY: published })).toThrow(
          /IDENTITY_HMAC_KEY/,
        );
        // In development they are fine: that is what they are for.
        expect(parseEnv({ ...base, IDENTITY_HMAC_KEY: published }).IDENTITY_HMAC_KEY).toBe(
          published,
        );
      }
    },
  );

  it('compares keys by the bytes they decode to, not by how they are spelt', () => {
    const published = PUBLISHED_IDENTITY_KEYS[2]!;
    const spellings = [
      published.replace(/=+$/, ''),
      published.replaceAll('+', '-').replaceAll('/', '_'),
      `${published}\n`,
    ];
    const deployed = {
      ...base,
      NODE_ENV: 'production',
      EMAIL_DRIVER: 'smtp',
      PUSH_DRIVER: 'firebase',
      ...AI,
      FIREBASE_SERVICE_ACCOUNT_FILE: '/run/secrets/firebase.json',
      STORAGE_DRIVER: 'r2',
      ...R2,
      SMTP_URL: 'smtp://x',
      EMAIL_FROM: 'BravyNix <no-reply@bravynix.in>',
      OTP_HMAC_SECRET: SECRET,
      JWT_SIGNING_KEY: 'pem',
      MFA_ENCRYPTION_KEY: KEY,
    };
    for (const spelt of spellings) {
      expect(() => parseEnv({ ...deployed, IDENTITY_HMAC_KEY: spelt })).toThrow(
        /IDENTITY_HMAC_KEY/,
      );
      // The same key spelt two ways is still one key.
      expect(() =>
        parseEnv({ ...base, IDENTITY_ENCRYPTION_KEY: published, IDENTITY_HMAC_KEY: spelt }),
      ).toThrow(/IDENTITY_HMAC_KEY/);
    }
  });

  it.each(['.env.example', 'demo.env'])(
    'lists every Aadhaar key that %s publishes, so production refuses it',
    (file) => {
      const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
      const published = [...text.matchAll(/^IDENTITY_(?:ENCRYPTION|HMAC)_KEY=(\S+)$/gm)].map(
        (match) => match[1],
      );
      expect(published).toHaveLength(2);
      for (const key of published) expect(PUBLISHED_IDENTITY_KEYS).toContain(key);
    },
  );

  it('validates minimum app versions', () => {
    expect(() => parseEnv({ ...base, MIN_APP_VERSION_IOS: '1.2' })).toThrow(/MIN_APP_VERSION_IOS/);
    expect(parseEnv({ ...base, MIN_APP_VERSION_IOS: '1.2.0' }).MIN_APP_VERSION_IOS).toBe('1.2.0');
  });

  describe('login code settings', () => {
    const deployed = {
      ...base,
      NODE_ENV: 'production',
      EMAIL_DRIVER: 'smtp',
      PUSH_DRIVER: 'firebase',
      ...AI,
      FIREBASE_SERVICE_ACCOUNT_FILE: '/run/secrets/firebase.json',
      STORAGE_DRIVER: 'r2',
      ...R2,
      SMTP_URL: 'smtp://x',
      EMAIL_FROM: 'BravyNix <no-reply@bravynix.in>',
    };

    it('needs a secret of at least 32 characters in staging and production', () => {
      expect(() => parseEnv(deployed)).toThrow(/OTP_HMAC_SECRET/);
      expect(() => parseEnv({ ...deployed, OTP_HMAC_SECRET: 'short' })).toThrow(/OTP_HMAC_SECRET/);
      expect(
        parseEnv({
          ...deployed,
          OTP_HMAC_SECRET: SECRET,
          JWT_SIGNING_KEY: 'pem',
          MFA_ENCRYPTION_KEY: KEY,
        }).OTP_HMAC_SECRET,
      ).toBe(SECRET);
    });

    it('needs a token signing key in staging and production only', () => {
      const withSecret = { ...deployed, OTP_HMAC_SECRET: SECRET, MFA_ENCRYPTION_KEY: KEY };
      expect(() => parseEnv(withSecret)).toThrow(/JWT_SIGNING_KEY/);
      expect(parseEnv({ ...withSecret, JWT_SIGNING_KEY: 'pem' }).JWT_KEY_ID).toBe('k1');
      expect(parseEnv({ ...base }).JWT_SIGNING_KEY).toBeUndefined();
    });

    it('needs a 32-byte authenticator key in staging and production only', () => {
      const withSecrets = { ...deployed, OTP_HMAC_SECRET: SECRET, JWT_SIGNING_KEY: 'pem' };
      expect(() => parseEnv(withSecrets)).toThrow(/MFA_ENCRYPTION_KEY/);
      expect(() => parseEnv({ ...withSecrets, MFA_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(
        /MFA_ENCRYPTION_KEY/,
      );
      expect(parseEnv({ ...withSecrets, MFA_ENCRYPTION_KEY: KEY }).MFA_ENCRYPTION_KEY).toBe(KEY);
      expect(parseEnv({ ...base }).MFA_ENCRYPTION_KEY).toBeUndefined();
    });

    it('does not need a secret in development, and echo is off by default', () => {
      const env = parseEnv({ ...base });
      expect(env.OTP_HMAC_SECRET).toBeUndefined();
      expect(env.OTP_DEV_ECHO).toBe(false);
    });

    it('allows the development echo in development and test only', () => {
      expect(parseEnv({ ...base, OTP_DEV_ECHO: 'true' }).OTP_DEV_ECHO).toBe(true);
      expect(parseEnv({ ...base, NODE_ENV: 'test', OTP_DEV_ECHO: 'true' }).OTP_DEV_ECHO).toBe(true);
      for (const NODE_ENV of ['staging', 'production']) {
        expect(() =>
          parseEnv({
            ...deployed,
            NODE_ENV,
            OTP_HMAC_SECRET: SECRET,
            JWT_SIGNING_KEY: 'pem',
            MFA_ENCRYPTION_KEY: KEY,
            OTP_DEV_ECHO: 'true',
          }),
        ).toThrow(/OTP_DEV_ECHO/);
      }
    });

    it('rejects anything but true or false for the echo', () => {
      expect(() => parseEnv({ ...base, OTP_DEV_ECHO: 'yes' })).toThrow(/OTP_DEV_ECHO/);
    });
  });
});

describe('the assistant settings', () => {
  it('needs the key for the gemini driver and refuses the fake driver when deployed', () => {
    expect(parseEnv({ ...base }).AI_DRIVER).toBe('fake');
    expect(() => parseEnv({ ...base, AI_DRIVER: 'gemini' })).toThrow(/GEMINI_API_KEY/);
    expect(parseEnv({ ...base, ...AI }).GEMINI_API_KEY).toBe(AI.GEMINI_API_KEY);
    for (const NODE_ENV of ['staging', 'production']) {
      expect(() =>
        parseEnv({ ...base, NODE_ENV, EMAIL_DRIVER: 'smtp', SMTP_URL: 'smtp://x' }),
      ).toThrow(/AI_DRIVER/);
    }
  });

  it('reads the pause, the timeout and the default monthly cap', () => {
    const env = parseEnv({
      ...base,
      AI_PAUSED: 'true',
      AI_TIMEOUT_MS: '10000',
      AI_DEFAULT_MONTHLY_QUESTIONS: '500',
    });
    expect([env.AI_PAUSED, env.AI_TIMEOUT_MS, env.AI_DEFAULT_MONTHLY_QUESTIONS]).toEqual([
      true,
      10000,
      500,
    ]);
    expect(parseEnv({ ...base }).AI_PAUSED).toBe(false);
    expect(() => parseEnv({ ...base, AI_TIMEOUT_MS: '10' })).toThrow(/AI_TIMEOUT_MS/);
  });
});
