# Deployment guide (for IT)

The system is cloud-neutral: two container images, one PostgreSQL database, one private object-storage bucket, an OpenID Connect identity provider, and the mobile app built with EAS. Host every part in an **in-Kingdom region** so personal data stays in Saudi Arabia (PDPL).

## 1. What to provision

| Component | Recommended service | Notes |
| --- | --- | --- |
| Container platform | Managed Kubernetes, or a managed container service | 2+ replicas of `api` and `web`; manifests in `deploy/k8s/yms.yaml` |
| Database | Managed PostgreSQL 16, private network only | Encryption at rest, TLS enforced, daily backups + point-in-time recovery (35 days), high availability |
| Object storage | S3-compatible private bucket | Block all public access, default encryption, versioning on, lifecycle per retention policy |
| Secrets | Cloud secret manager / key vault | `JWT_SECRET`, `FIELD_ENCRYPTION_KEY`, DB passwords, OIDC client secret |
| TLS certificate | Company certificate or managed certificate | Note its public key hash for mobile pinning (step 6) |
| Identity provider | Microsoft Entra ID (or any OIDC provider) | App registration for company SSO; MFA enforced by Conditional Access |
| Logs | Company SIEM | Ship container stdout (JSON) |
| Web application firewall | In front of the ingress | OWASP core rule set |

## 2. Database

1. As the database administrator run `deploy/db-roles.sql` (creates `yms_owner` for migrations and `yms_app` for the API).
2. Migrations run as `yms_owner`: `node dist/db/migrate.js` (the Kubernetes `yms-migrate` Job does this). Migration 002 removes update/delete rights on the audit log from `yms_app`.
3. Seed the site and its layout once, as `yms_owner`:

```bash
SITE_CODE=RUH-01 SITE_NAME="Riyadh stockyard" SITE_CITY=Riyadh SITE_OPERATOR=WAKSA \
SITE_ZONES=11 SITE_ROWS=28 SITE_CAPACITY=500 SITE_DOCKS=2 node dist/db/seed.js
```

   Correct the bays in individual rows later with `PATCH /api/v1/sites/{siteId}/rows/{rowId}` (admin only).

4. Create the first administrator: `ADMIN_EMAIL=… ADMIN_NAME=… node dist/scripts/create-admin.js` (company SSO account), or add `ADMIN_PASSWORD` for a local account.

## 3. Company single sign-on (Microsoft Entra ID example)

1. Register an application. Redirect URI (Web): `https://<host>/api/v1/auth/sso/callback`.
2. Create a client secret; store it as `OIDC_CLIENT_SECRET`.
3. Set `OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0`, `OIDC_CLIENT_ID`, `SSO_ALLOWED_DOMAINS`.
4. Enforce MFA for the app with Conditional Access. First-time SSO users are created as read-only **staff**; an admin raises roles.

## 4. Build and release

CI (`.github/workflows/ci.yml`) runs tests, builds, `npm audit`, a secret scan, a container scan (Trivy, fails on fixable HIGH/CRITICAL) and CodeQL. Then:

```bash
docker build -t <registry>/yms-api:<tag> backend
docker build -t <registry>/yms-web:<tag> web
docker push …
```

Release order: run the `yms-migrate` Job with the new tag, then update the `api` and `web` Deployments.

## 5. Configuration

All settings are environment variables, listed with comments in `backend/.env.example`. In production the API refuses to start unless `WEB_ORIGIN`/`API_PUBLIC_URL` use https and `DATABASE_SSL=true`. The web app and API share **one host name**: the `web` nginx forwards `/api/` to the API, so the refresh cookie stays first-party.

## 6. Mobile apps

1. Install EAS CLI, sign in with the company Expo account, run `eas init` in `mobile/` and put the project id in `app.json`.
2. Set in `mobile/app.json → extra`: `apiUrl` (`https://<host>`), `pinnedHost` (`<host>`) and **two** `publicKeyPins` — the base64 SHA-256 of the current certificate's public key and of a backup key:

```bash
openssl s_client -connect <host>:443 -servername <host> </dev/null 2>/dev/null \
  | openssl x509 -pubkey -noout | openssl pkey -pubin -outform der \
  | openssl dgst -sha256 -binary | base64
```

   Release builds refuse to start without two pins. Rotate certificates only to a key that is already pinned, then ship a new app version with the next backup pin.
3. Build: `eas build --platform android --profile production` and `--platform ios`.
4. Distribute: Apple Business Manager (custom app) or TestFlight for iPhone; Managed Google Play (private app) for Android. Enrol company phones in MDM so a lost phone can be wiped.
5. App identifiers: `sa.ahm.yms` (iOS and Android), URL scheme `ahmyms://` (used only for the SSO return).

## 7. Monitoring

- Health: `GET /health/live`, `GET /health/ready` (checks the database).
- Alert on: 5xx rate, p95 latency > 1 s, `auth.locked` and `auth.refresh_reuse_detected` audit events, database CPU/storage, failed backups.
- Every response carries `X-Request-Id`; users see the first 8 characters in error messages, which match the log line.

## 8. Local stack (testing only)

`deploy/docker-compose.yml` starts PostgreSQL, MinIO, the API and the web app on `http://localhost:8088`. Photo upload links point at the internal MinIO name and do not work from a phone in this setup.
