# Operations runbook

| Situation | What to do |
| --- | --- |
| A user is locked out | Admin → Users & access → **Unlock**. Locks also clear on their own after 15 minutes. |
| A user lost their phone / authenticator | Admin → **Reset MFA**. They set up a new authenticator at next sign-in. For a company phone, also wipe it through MDM. |
| A user leaves or a 3PL contract ends | Admin → **Disable** (signs them out everywhere at once). For SSO users, also disable them in the company directory. |
| Suspected stolen session | Audit log → filter "Sign-ins and failures". `auth.refresh_reuse_detected` means a copied token was used; that session family is already revoked. Disable the account if in doubt. |
| A row has the wrong number of bays | `PATCH /api/v1/sites/{siteId}/rows/{rowId}` with `{"bayCount": n}` as an admin. Bays that hold a car cannot be removed. |
| Add a new yard | Run the seed with a new `SITE_CODE` and its zones, rows, capacity and operator. |
| A car must leave before it is marked ready | A manager records the gate-out with an override reason; it is audited. |
| User reports an error | Ask for the 8-character reference in the message; search logs for that `X-Request-Id`. |
| Rotate `JWT_SECRET` | Update the secret and restart the API. Everyone signs in again. |
| Rotate `FIELD_ENCRYPTION_KEY` | Not supported in place: it encrypts authenticator seeds. Plan a reset-MFA campaign before changing it. |
| Renew the TLS certificate | Only to a key already pinned in the mobile app (see DEPLOYMENT.md §6). Otherwise the app stops connecting. |
| Restore from backup | Restore to a new database, point `DATABASE_URL` at it, run migrations (no-op if current), restart the API. |
