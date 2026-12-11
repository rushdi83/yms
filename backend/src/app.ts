import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { Config } from './config.js';
import type { Database } from './db/types.js';
import { authenticate, Tokens } from './lib/auth.js';
import { HttpError } from './lib/errors.js';
import { Storage } from './lib/storage.js';
import { Oidc } from './lib/oidc.js';
import { authRoutes } from './routes/auth.js';
import { yardRoutes } from './routes/yard.js';
import { gateRoutes } from './routes/gate.js';
import { taskRoutes } from './routes/tasks.js';
import { appointmentRoutes } from './routes/appointments.js';
import { adminRoutes } from './routes/admin.js';

export interface Ctx {
  db: Kysely<Database>;
  cfg: Config;
  tokens: Tokens;
  storage: Storage;
  oidc: Oidc;
  auth: ReturnType<typeof authenticate>;
}

export async function buildApp(db: Kysely<Database>, cfg: Config): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: cfg.TRUST_PROXY,
    bodyLimit: 256 * 1024,
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    },
    logger:
      cfg.NODE_ENV === 'test'
        ? false
        : {
            level: cfg.LOG_LEVEL,
            redact: {
              paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.code', '*.refreshToken', '*.accessToken', '*.mfaToken'],
              censor: '[redacted]',
            },
          },
  });

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    hsts: { maxAge: 31_536_000, includeSubDomains: true, preload: true },
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await app.register(cors, {
    origin: [cfg.WEB_ORIGIN],
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Client', 'X-Device-Platform', 'X-Request-Id', 'X-CSRF'],
    maxAge: 600,
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: cfg.RATE_LIMIT_PER_MIN,
    timeWindow: '1 minute',
    keyGenerator: (req) => {
      const h = req.headers.authorization;
      return h ? `t:${h.slice(-24)}` : `ip:${req.ip}`;
    },
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Request-Id', req.id);
    reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details, requestId: req.id });
    }
    const e = err as { statusCode?: number; code?: string; message: string; validation?: unknown };
    if (e.statusCode === 429) {
      return reply.status(429).send({ error: 'rate_limited', message: 'Too many requests, slow down', requestId: req.id });
    }
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: 'bad_request', message: 'Malformed request', requestId: req.id });
    }
    // Postgres constraint errors → 409 without leaking SQL.
    if (e.code === '23505' || e.code === '23P01') {
      return reply.status(409).send({ error: 'conflict', message: 'This conflicts with an existing record', requestId: req.id });
    }
    if (e.code === '23514' || e.code === '22P02' || e.code === '23503') {
      return reply.status(400).send({ error: 'bad_request', message: 'Invalid value', requestId: req.id });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: 'internal', message: 'Something went wrong', requestId: req.id });
  });
  app.setNotFoundHandler((req, reply) => reply.status(404).send({ error: 'not_found', message: 'Route not found', requestId: req.id }));

  const tokens = new Tokens(db, cfg);
  const ctx: Ctx = { db, cfg, tokens, storage: new Storage(cfg), oidc: new Oidc(cfg), auth: authenticate(db, tokens) };

  app.get('/health/live', { config: { rateLimit: false } }, async () => ({ ok: true }));
  app.get('/health/ready', { config: { rateLimit: false } }, async (_req, reply) => {
    try {
      await db.selectFrom('site').select('id').limit(1).execute();
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false });
    }
  });

  await app.register(
    async (api) => {
      await authRoutes(api, ctx);
      await yardRoutes(api, ctx);
      await gateRoutes(api, ctx);
      await taskRoutes(api, ctx);
      await appointmentRoutes(api, ctx);
      await adminRoutes(api, ctx);
    },
    { prefix: '/api/v1' },
  );

  return app;
}
