import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: z.string().url(),
  DATABASE_SSL: bool.default(false),
  DATABASE_POOL_MAX: z.coerce.number().int().default(10),

  // Secrets — at least 32 random bytes each, base64. Generate with: openssl rand -base64 48
  JWT_SECRET: z.string().min(43, 'JWT_SECRET must be at least 32 bytes of randomness'),
  FIELD_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'FIELD_ENCRYPTION_KEY must be 32 bytes, base64'),

  ACCESS_TOKEN_TTL_SEC: z.coerce.number().int().default(15 * 60),
  REFRESH_TOKEN_TTL_SEC: z.coerce.number().int().default(12 * 60 * 60),
  MAX_FAILED_LOGINS: z.coerce.number().int().default(5),
  LOCKOUT_MINUTES: z.coerce.number().int().default(15),

  // Public addresses
  WEB_ORIGIN: z.string().url(), // e.g. https://yms.ahm.sa
  API_PUBLIC_URL: z.string().url(), // e.g. https://api.yms.ahm.sa
  MOBILE_REDIRECT_URI: z.string().default('ahmyms://auth'),
  TRUST_PROXY: bool.default(true),

  // Company SSO (OpenID Connect). Leave OIDC_ISSUER empty to disable SSO.
  OIDC_ISSUER: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  OIDC_CLIENT_ID: z.string().optional(),
  OIDC_CLIENT_SECRET: z.string().optional(),
  SSO_ALLOWED_DOMAINS: z.string().default(''), // comma separated, e.g. ahm.sa,afm.sa
  SSO_DEFAULT_COMPANY: z.string().default('AHM'),

  // Object storage for damage photos (S3-compatible)
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('me-central-1'),
  S3_BUCKET: z.string().default('yms-damage-photos'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(false),

  RATE_LIMIT_PER_MIN: z.coerce.number().int().default(300),
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().default(10),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${msg}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === 'production') {
    if (!cfg.WEB_ORIGIN.startsWith('https://') || !cfg.API_PUBLIC_URL.startsWith('https://')) {
      throw new Error('In production WEB_ORIGIN and API_PUBLIC_URL must use https');
    }
    if (!cfg.DATABASE_SSL) throw new Error('In production DATABASE_SSL must be true');
  }
  return cfg;
}
