# Go-live security checklist

Tick every line before real data enters the system. Owner in brackets.

## Hosting and data (IT)
- [ ] All components in an in-Kingdom cloud region; data-processing agreement with the provider signed.
- [ ] Database reachable only on the private network; TLS required; encryption at rest on.
- [ ] Separate `yms_owner` / `yms_app` database roles (`deploy/db-roles.sql`); app role confirmed unable to update or delete `audit_log`.
- [ ] Damage-photo bucket private (public access blocked), encrypted, versioned.
- [ ] Secrets only in the secret manager; `JWT_SECRET` ≥ 48 random bytes; `FIELD_ENCRYPTION_KEY` 32 random bytes; nothing secret in git (CI secret scan green).
- [ ] Daily backups with point-in-time recovery (35 days); one restore tested.
- [ ] Web application firewall in front of the ingress; TLS 1.2+ only; HSTS active.
- [ ] Kubernetes namespace enforces the `restricted` pod security standard; network policies applied (default deny).

## Identity (IT + system owner)
- [ ] Company SSO configured; MFA enforced by Conditional Access; `SSO_ALLOWED_DOMAINS` set.
- [ ] First admin created; demo users absent (`SEED_DEMO` never set in production).
- [ ] 3PL and transporter accounts created only on request from the contract owner; each 3PL operator tied to one site.
- [ ] Leaver process: disabling an account in the YMS (or in the company directory for SSO users) is part of off-boarding.
- [ ] Quarterly access review of all accounts and roles (export from Users & access).

## Application (IT / vendor)
- [ ] CI green: tests, dependency audit (no HIGH/CRITICAL), container scan, CodeQL.
- [ ] Independent penetration test of the web app, API and both mobile apps; all high and critical findings fixed and re-tested.
- [ ] Logs reach the SIEM; alerts for lockouts, refresh-token reuse, 5xx spikes.
- [ ] Rate limits reviewed for real traffic (defaults: 300 requests/min per user, 10 sign-in attempts/min per IP).

## Mobile (IT)
- [ ] Two public-key pins set in `app.json`; release build tested against production and against a proxy (must refuse to connect).
- [ ] Apps distributed privately (Apple Business Manager / Managed Google Play); company phones enrolled in MDM with screen lock required.
- [ ] Verified on a test phone: app locks after 5 minutes in the background; sign-out clears the offline queue; screenshots blocked on Android.

## Governance (system owner)
- [ ] NCA ECC review completed by the cybersecurity function (control mapping is in the specification).
- [ ] Data retention decided for audit logs, gate events and photos, and set as storage lifecycle rules.
- [ ] Incident response contact and procedure recorded in the runbook.
