import { Issuer, generators, type Client } from 'openid-client';
import type { Config } from '../config.js';
import { HttpError } from './errors.js';

/** Company single sign-on (OpenID Connect authorization code flow with PKCE). */
export class Oidc {
  private client?: Promise<Client>;
  constructor(private cfg: Config) {}

  get enabled() {
    return Boolean(this.cfg.OIDC_ISSUER && this.cfg.OIDC_CLIENT_ID);
  }

  private getClient(): Promise<Client> {
    if (!this.enabled) throw new HttpError(404, 'sso_disabled', 'Single sign-on is not configured');
    this.client ??= Issuer.discover(this.cfg.OIDC_ISSUER!).then(
      (issuer) =>
        new issuer.Client({
          client_id: this.cfg.OIDC_CLIENT_ID!,
          client_secret: this.cfg.OIDC_CLIENT_SECRET,
          redirect_uris: [this.callbackUrl],
          response_types: ['code'],
        }),
    );
    return this.client;
  }

  get callbackUrl() {
    return `${this.cfg.API_PUBLIC_URL}/api/v1/auth/sso/callback`;
  }

  async start() {
    const client = await this.getClient();
    const state = generators.state();
    const nonce = generators.nonce();
    const verifier = generators.codeVerifier();
    const url = client.authorizationUrl({
      scope: 'openid email profile',
      state,
      nonce,
      code_challenge: generators.codeChallenge(verifier),
      code_challenge_method: 'S256',
    });
    return { url, state, nonce, verifier };
  }

  /** Returns the verified e-mail and name from the ID token. */
  async finish(query: Record<string, string>, saved: { state: string; nonce: string; verifier: string }) {
    const client = await this.getClient();
    const tokenSet = await client.callback(this.callbackUrl, query, { state: saved.state, nonce: saved.nonce, code_verifier: saved.verifier });
    const claims = tokenSet.claims();
    const email = String(claims.email ?? claims.preferred_username ?? claims.upn ?? '').toLowerCase();
    if (!email.includes('@')) throw new HttpError(400, 'sso_no_email', 'The identity provider did not return an e-mail address');
    const domain = email.split('@')[1]!;
    const allowed = this.cfg.SSO_ALLOWED_DOMAINS.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
    if (allowed.length && !allowed.includes(domain)) throw new HttpError(403, 'sso_domain', 'This e-mail domain may not sign in');
    return { email, name: String(claims.name ?? email) };
  }
}
