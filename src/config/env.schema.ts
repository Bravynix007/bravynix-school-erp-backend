import { z } from 'zod';

const csv = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

/** `no-reply@example.in` or `Display Name <no-reply@example.in>`. */
const SENDER = /^(?:[^<>@]+ <[^\s<>@]+@[^\s<>@]+\.[a-z]{2,}>|[^\s<>@]+@[^\s<>@]+\.[a-z]{2,})$/i;

const semver = z
  .string()
  .regex(/^\d+\.\d+\.\d+$/, 'must look like 1.4.2')
  .optional();

/** A 32-byte key, base64 encoded (`openssl rand -base64 32`). */
const base64Key32 = z
  .string()
  .refine((key) => Buffer.from(key, 'base64').length === 32, '32 bytes, base64 encoded');

/** A key as the bytes it decodes to: padding, base64url and whitespace spell the same key. */
const keyBytes = (key: string): Buffer => Buffer.from(key, 'base64');

/**
 * The Aadhaar keys that are published in the repository (`.env.example`, `demo.env`, the test setup). They are for
 * development only; staging and production refuse them, so a copied example file cannot protect real numbers.
 */
export const PUBLISHED_IDENTITY_KEYS: readonly string[] = [
  'ZGV2ZWxvcG1lbnQtb25seS1lbmNyeXB0aW9uLWtleSE=',
  'ZGV2ZWxvcG1lbnQtb25seS1obWFjLWtleS0xMjM0NSE=',
  Buffer.alloc(32, 11).toString('base64'),
  Buffer.alloc(32, 13).toString('base64'),
];

/**
 * Every environment variable the API reads. The process refuses to start when
 * one is missing or malformed, so a bad deploy fails at boot, not at the first
 * request that needs the value.
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /** Express "trust proxy" hops; 1 behind the Cloud Run front end. */
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),

    /** Connection for the app's own user (DML only, subject to row-level security). */
    DATABASE_URL: z.url(),
    /** Connection for the migration user, which owns the schema. Falls back to DATABASE_URL. */
    DATABASE_MIGRATION_URL: z.url().optional(),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    /** Statement timeout in ms (API design 13.3). */
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),

    /** Origins allowed to call the API from a browser (the Super Admin console). */
    CORS_ORIGINS: csv,

    EMAIL_DRIVER: z.enum(['memory', 'log', 'smtp']).default('log'),
    /** smtp://user:pass@host:port, for Mailpit locally or the SES SMTP endpoint. */
    SMTP_URL: z.string().optional(),
    EMAIL_FROM: z.string().default('BravyNix School ERP <no-reply@localhost>'),

    /**
     * log | firebase. `log` sends nothing (development, tests, demo); `firebase` sends through FCM (SDD 18) and
     * needs the project's service-account key, as JSON text (Secret Manager) or as a file (a laptop). Staging and
     * production require `firebase`.
     */
    PUSH_DRIVER: z.enum(['log', 'firebase']).default('log'),
    FIREBASE_SERVICE_ACCOUNT_JSON: z.string().optional(),
    FIREBASE_SERVICE_ACCOUNT_FILE: z.string().optional(),

    /**
     * Secret for the keyed hashes of emails and login codes (SDD 13.2), at
     * least 32 characters. Required in staging and production; elsewhere a
     * random one is made at start, so codes do not survive a restart.
     */
    OTP_HMAC_SECRET: z.string().min(32).optional(),
    /**
     * The one-time token that opens `POST /v1/platform/super-admins/bootstrap`, which makes the very first Super Admin
     * (API design 10.4d, PLT-49). At least 32 characters, from Secret Manager. Unset (the normal state) the route
     * answers 404 as if it did not exist. While set, a wrong token is 403; with the right one, 409 once a Super Admin
     * exists. Remove it from the deployment after the first Super Admin is made.
     */
    BOOTSTRAP_TOKEN: z.string().min(32).optional(),
    /**
     * The ES256 private key (PKCS#8 PEM, `\n` accepted for line breaks) that
     * signs access tokens (SDD 13.2). Required in staging and production,
     * where it comes from Secret Manager; elsewhere a key is made at start, so
     * tokens do not survive a restart.
     */
    JWT_SIGNING_KEY: z.string().min(1).optional(),
    /**
     * 32 random bytes, base64: encrypts Super Admin authenticator secrets at
     * rest (AES-256-GCM, DDD 15.6). Required in staging and production, from
     * Secret Manager; elsewhere a key is made at start, so enrolled
     * authenticators do not survive a restart.
     */
    MFA_ENCRYPTION_KEY: base64Key32.optional(),
    /**
     * 32 random bytes, base64: encrypts the Aadhaar numbers of staff and students at rest (AES-256-GCM, DDD 15.6).
     * Required everywhere and never made at start: a number sealed with a key that is gone cannot be read again.
     * Losing it loses every stored number, so it is backed up like the database.
     */
    IDENTITY_ENCRYPTION_KEY: base64Key32,
    /**
     * 32 random bytes, base64: the key of the keyed hash that finds a second record for the same Aadhaar
     * (DDD 15.6). Required everywhere and separate from the encryption key; changing it breaks duplicate checks.
     */
    IDENTITY_HMAC_KEY: base64Key32,
    /** Names the signing key in the token header, so a rotated key can be told apart. */
    JWT_KEY_ID: z.string().min(1).max(40).default('k1'),
    /**
     * Development only: a login code request for a registered account also
     * returns the code, so the app can be tried without a mail server. The
     * process refuses to start with it on in staging or production.
     */
    OTP_DEV_ECHO: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),

    /**
     * Where files are kept (API design 15). `local` is the server's own disk, for development, tests and the demo;
     * staging and production refuse it. `r2` (Cloudflare R2, decision of 8 Nov 2026) is the production store and
     * needs the R2 settings below.
     */
    STORAGE_DRIVER: z.enum(['local', 'r2']).default('local'),
    /**
     * R2 (STORAGE_DRIVER=r2): the account's S3 address, an access key made for the bucket, and the bucket. Public
     * images go to R2_PUBLIC_BUCKET (the same bucket unless one is named, under keys that begin `public/`) and are read
     * at R2_PUBLIC_BASE_URL: the r2.dev address in development, a custom domain that serves only `/public/` in
     * production. The access key comes from Secret Manager and is never committed.
     */
    R2_ENDPOINT: z.url().optional(),
    R2_ACCESS_KEY_ID: z.string().min(1).optional(),
    R2_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    R2_BUCKET: z.string().min(1).optional(),
    R2_PUBLIC_BUCKET: z.string().min(1).optional(),
    R2_PUBLIC_BASE_URL: z.url().optional(),
    /**
     * Where the local file store keeps uploads (development, tests and the demo; API design 15). Deployed
     * environments use R2 instead.
     */
    STORAGE_LOCAL_DIR: z.string().min(1).default('.local-storage'),
    /** The address clients reach this API at, for the upload and download links the local store hands out. */
    STORAGE_LOCAL_BASE_URL: z.url().optional(),

    /** Below these app versions the API answers 426 APP_UPDATE_REQUIRED (API design 5.2). */
    MIN_APP_VERSION_ANDROID: semver,
    MIN_APP_VERSION_IOS: semver,
    PLAY_STORE_URL: z.url().optional(),
    APP_STORE_URL: z.url().optional(),

    /** Questions one parent account may ask the assistant about one child in an India day (PRD 7.15; API design 10.24). */
    AI_DAILY_QUESTION_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
    /** The assistant's model: `gemini` (Gemini through Genkit, needs `GEMINI_API_KEY`) or `fake` (development and tests). */
    AI_DRIVER: z.enum(['fake', 'gemini']).default('fake'),
    /** The Gemini key. Only in the secret store of the deployment, never in the repository or the app (SDD 13.6). */
    GEMINI_API_KEY: z.string().min(1).optional(),
    AI_MODEL: z.string().min(1).default('gemini-2.5-flash'),
    /** How long one answer may take before the question is given up (API design 10.24: 25 seconds). */
    AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(25000),
    /** Questions a month for an Institution that has no cap of its own (PRD decision 39). */
    AI_DEFAULT_MONTHLY_QUESTIONS: z.coerce.number().int().min(0).max(1000000).default(3000),
    /** The emergency switch for the whole platform: the assistant answers 503 `AI_PAUSED`. */
    AI_PAUSED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),

    /** Serve the OpenAPI document at /docs. Never on in production. */
    OPENAPI_UI: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
  })
  .superRefine((env, ctx) => {
    if (env.EMAIL_DRIVER === 'smtp' && !env.SMTP_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_URL'],
        message: 'is required when EMAIL_DRIVER=smtp',
      });
    }
    const deployed = env.NODE_ENV === 'staging' || env.NODE_ENV === 'production';
    if (env.AI_DRIVER === 'gemini' && !env.GEMINI_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['GEMINI_API_KEY'],
        message: 'is required when AI_DRIVER=gemini',
      });
    }
    if (deployed && env.AI_DRIVER === 'fake') {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_DRIVER'],
        message: 'must be gemini in staging and production: the fake driver answers nothing real',
      });
    }
    if (
      env.PUSH_DRIVER === 'firebase' &&
      !env.FIREBASE_SERVICE_ACCOUNT_JSON &&
      !env.FIREBASE_SERVICE_ACCOUNT_FILE
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIREBASE_SERVICE_ACCOUNT_JSON'],
        message: 'or FIREBASE_SERVICE_ACCOUNT_FILE is required when PUSH_DRIVER=firebase',
      });
    }
    if (env.STORAGE_DRIVER === 'r2') {
      for (const name of [
        'R2_ENDPOINT',
        'R2_ACCESS_KEY_ID',
        'R2_SECRET_ACCESS_KEY',
        'R2_BUCKET',
        'R2_PUBLIC_BASE_URL',
      ] as const) {
        if (!env[name]) {
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when STORAGE_DRIVER=r2',
          });
        }
      }
    }
    // An r2.dev address serves every object of its bucket. With one bucket for all files that would include the
    // private ones, so a deployed API may use it only for a bucket of public images alone; the custom domain that
    // serves `/public/` only is the other way (API design 15.1).
    if (
      deployed &&
      env.STORAGE_DRIVER === 'r2' &&
      env.R2_PUBLIC_BASE_URL &&
      // A value that is no address is refused on its own by `z.url()`; it has no host to read here.
      URL.canParse(env.R2_PUBLIC_BASE_URL) &&
      new URL(env.R2_PUBLIC_BASE_URL).hostname.endsWith('.r2.dev') &&
      (!env.R2_PUBLIC_BUCKET || env.R2_PUBLIC_BUCKET === env.R2_BUCKET)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['R2_PUBLIC_BASE_URL'],
        message:
          'may not be an r2.dev address in staging and production while the public images share a bucket with private files: use a custom domain that serves only /public/, or name a separate R2_PUBLIC_BUCKET',
      });
    }
    if (deployed && env.PUSH_DRIVER !== 'firebase') {
      ctx.addIssue({
        code: 'custom',
        path: ['PUSH_DRIVER'],
        message: 'must be firebase in staging and production',
      });
    }
    if (deployed && env.EMAIL_DRIVER !== 'smtp') {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_DRIVER'],
        message: 'must be smtp in staging and production',
      });
    }
    // SES rejects an @localhost or malformed sender, which would stop every
    // login code (B7).
    if (deployed && (!SENDER.test(env.EMAIL_FROM) || /@localhost>?$/i.test(env.EMAIL_FROM))) {
      ctx.addIssue({
        code: 'custom',
        path: ['EMAIL_FROM'],
        message: 'must be a verified sender address in staging and production',
      });
    }
    if (deployed && !env.OTP_HMAC_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_HMAC_SECRET'],
        message: 'is required in staging and production',
      });
    }
    if (deployed && !env.JWT_SIGNING_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SIGNING_KEY'],
        message: 'is required in staging and production',
      });
    }
    if (deployed && !env.MFA_ENCRYPTION_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['MFA_ENCRYPTION_KEY'],
        message: 'is required in staging and production',
      });
    }
    if (keyBytes(env.IDENTITY_ENCRYPTION_KEY).equals(keyBytes(env.IDENTITY_HMAC_KEY))) {
      ctx.addIssue({
        code: 'custom',
        path: ['IDENTITY_HMAC_KEY'],
        message: 'must differ from IDENTITY_ENCRYPTION_KEY: one key never does two jobs',
      });
    }
    for (const name of ['IDENTITY_ENCRYPTION_KEY', 'IDENTITY_HMAC_KEY'] as const) {
      const given = keyBytes(env[name]);
      if (deployed && PUBLISHED_IDENTITY_KEYS.some((key) => keyBytes(key).equals(given))) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message:
            'is a development key published in the repository: make a new one for staging and production',
        });
      }
    }
    if (deployed && env.STORAGE_DRIVER === 'local') {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_DRIVER'],
        message:
          'must not be local in staging and production: the server disk is lost on a restart',
      });
    }
    if (deployed && env.OTP_DEV_ECHO) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_DEV_ECHO'],
        message: 'must be false in staging and production',
      });
    }
    if (env.NODE_ENV === 'production' && env.OPENAPI_UI) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPENAPI_UI'],
        message: 'must be false in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
