# AHM Yard Management System (YMS)

Cloud yard management for AHM and AFM finished-vehicle stockyards: yard map (11 zones × 28 rows, 500 bays per site by default), gate-in/out with damage capture, PDI and maintenance tasks, truck appointments, users and an append-only audit log.

| Folder | What it is | Stack |
| --- | --- | --- |
| `backend/` | REST API, database migrations, seed, tests | Node.js 22, TypeScript, Fastify 5, PostgreSQL 16 (Kysely, parameterised SQL) |
| `web/` | Dashboard for managers, staff, 3PL supervisors and transporters | React 18, TypeScript, Vite; served by unprivileged nginx |
| `mobile/` | Yard operator app for Android and iPhone (one codebase) | React Native 0.88 with Expo SDK 58, built with EAS |
| `deploy/` | Local stack, Kubernetes manifests, database roles | Docker Compose, Kubernetes |
| `docs/` | Deployment guide, security checklist, operations runbook | — |
| `.github/workflows/ci.yml` | Tests, builds, dependency audit, secret scan, image scan, CodeQL | GitHub Actions |

The architecture and security specification is a separate document shared with this package.

## Run it locally (developer machine)

Requirements: Node.js 22, PostgreSQL 16.

```bash
# 1. API
cd backend
cp .env.example .env              # fill JWT_SECRET and FIELD_ENCRYPTION_KEY (see comments)
npm ci
npm run build
npm run db:migrate                # needs DATABASE_URL in the environment
SEED_DEMO=true npm run db:seed    # demo site, 5 demo users, ~430 demo vehicles — never in production
npm run dev                       # http://localhost:8080

# 2. Web (second terminal)
cd web && npm ci && npm run dev   # http://localhost:5173 (proxies /api to :8080)

# 3. Mobile (third terminal) — needs a development build because of camera, biometrics and pinning
cd mobile && npm ci
# set extra.apiUrl in app.json to your machine's address, then:
npx expo run:android   # or: npx expo run:ios (macOS + Xcode)
```

Test sign-in (full admin access): `tester@demo.local`, password `Yms-Test-OliQAqj1-59`.

Demo sign-in: `manager@demo.local`, `operator@demo.local`, `driver@demo.local`, `admin@demo.local`, password `Demo-Password-2026`. The first sign-in asks you to set up an authenticator app.

Or run everything in containers: see `deploy/docker-compose.yml`.

## Tests

```bash
cd backend && npm test   # 32 tests against a real PostgreSQL (TEST_ADMIN_DATABASE_URL)
```

They cover sign-in with MFA, lockout, code replay, refresh-token rotation and theft detection, CSRF on the web refresh, site scoping between 3PLs, role checks, input rejection, the gate/move/PDI/release workflow, dock double-booking and the database-level immutability of the audit log.

## Production

Follow `docs/DEPLOYMENT.md`, then `docs/SECURITY-CHECKLIST.md` before go-live.
