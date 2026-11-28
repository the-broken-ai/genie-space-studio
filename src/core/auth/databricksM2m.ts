import { redact, registerSecret } from './redact';
import { CachedToken } from './tokenCache';
import { AuthDeps, AuthError, AuthProvider, TokenOptions } from './types';

export class OAuthError extends AuthError {
  constructor(
    message: string,
    readonly errorCode: string | undefined,
    readonly status: number,
  ) {
    super(message, errorCode);
    this.name = 'OAuthError';
  }
}

interface TokenEndpointResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

/** Reads a token endpoint response, tolerating non-JSON bodies. */
export function parseTokenResponse(text: string, status: number, ok: boolean, provider: string): { token: string; expiresIn: number } {
  let json: TokenEndpointResponse = {};
  try {
    json = JSON.parse(text) as TokenEndpointResponse;
  } catch {
    // Reported below.
  }
  if (!ok || !json.access_token) {
    const detail = json.error_description ?? json.error ?? text.slice(0, 300);
    throw new OAuthError(
      redact(`${provider} token request failed (HTTP ${status}${json.error ? ` ${json.error}` : ''}): ${detail}`),
      json.error,
      status,
    );
  }
  return { token: json.access_token, expiresIn: json.expires_in ?? 3600 };
}

/** Databricks service principal with a Databricks-generated OAuth secret (client credentials, M2M). */
export class DatabricksM2mAuth implements AuthProvider {
  readonly summary: string;
  private readonly cache: CachedToken;

  constructor(
    readonly host: string,
    readonly clientId: string,
    clientSecret: string,
    deps: Pick<AuthDeps, 'fetchFn' | 'now'>,
  ) {
    registerSecret(clientSecret);
    this.summary = `Databricks service principal ${clientId} (OAuth M2M)`;
    this.cache = new CachedToken(
      async () => {
        const response = await deps.fetchFn(new URL('/oidc/v1/token', host), {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'all-apis' }).toString(),
          signal: AbortSignal.timeout(30_000),
        });
        const parsed = parseTokenResponse(await response.text(), response.status, response.ok, 'Databricks OAuth');
        return { token: parsed.token, expiresAt: deps.now() + parsed.expiresIn * 1000 };
      },
      undefined,
      deps.now,
    );
  }

  getToken(options?: TokenOptions): Promise<string> {
    return this.cache.get(options?.force);
  }
}
