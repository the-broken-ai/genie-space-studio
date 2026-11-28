import { parseTokenResponse } from './databricksM2m';
import { redact, registerSecret } from './redact';
import { CachedToken, jwtExpiry, parseEpochSeconds, parseTimestamp } from './tokenCache';
import { AuthDeps, AuthError, AuthProvider, AZURE_DATABRICKS_APP_ID, AZURE_DATABRICKS_SCOPE, TokenOptions } from './types';

/** Azure service principal with a client secret (Microsoft Entra ID client credentials). */
export class AzureSpnAuth implements AuthProvider {
  readonly summary: string;
  private readonly cache: CachedToken;

  constructor(
    readonly host: string,
    readonly tenantId: string,
    readonly clientId: string,
    clientSecret: string,
    deps: Pick<AuthDeps, 'fetchFn' | 'now'>,
  ) {
    registerSecret(clientSecret);
    this.summary = `Azure service principal ${clientId} in tenant ${tenantId}`;
    this.cache = new CachedToken(
      async () => {
        const response = await deps.fetchFn(
          `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body: new URLSearchParams({
              grant_type: 'client_credentials',
              client_id: clientId,
              client_secret: clientSecret,
              scope: AZURE_DATABRICKS_SCOPE,
            }).toString(),
            signal: AbortSignal.timeout(30_000),
          },
        );
        const parsed = parseTokenResponse(await response.text(), response.status, response.ok, 'Microsoft Entra ID');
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

interface AzureCliToken {
  accessToken?: string;
  expires_on?: string | number;
  expiresOn?: string;
  tokenType?: string;
}

/** Parses the JSON printed by `az account get-access-token`. */
export function parseAzureCliToken(stdout: string, now: number): { token: string; expiresAt: number } {
  let json: AzureCliToken;
  try {
    json = JSON.parse(stdout) as AzureCliToken;
  } catch {
    throw new AuthError(redact(`The Azure CLI did not print JSON: ${stdout.slice(0, 300)}`));
  }
  if (!json.accessToken) {
    throw new AuthError('The Azure CLI output has no accessToken. Run "az login" for this tenant.');
  }
  return {
    token: json.accessToken,
    expiresAt: parseEpochSeconds(json.expires_on) ?? parseTimestamp(json.expiresOn) ?? jwtExpiry(json.accessToken) ?? now + 10 * 60_000,
  };
}

/** The user's existing `az login`, read through `az account get-access-token`. */
export class AzureCliAuth implements AuthProvider {
  readonly summary: string;
  private readonly cache: CachedToken;

  constructor(
    readonly host: string,
    tenantId: string | undefined,
    readonly deps: Pick<AuthDeps, 'now' | 'runCli' | 'azureCliPath' | 'env'>,
  ) {
    this.summary = `Azure CLI login${tenantId ? ` (tenant ${tenantId})` : ''}`;
    this.cache = new CachedToken(
      async () => {
        const args = ['account', 'get-access-token', '--resource', AZURE_DATABRICKS_APP_ID, '--output', 'json'];
        if (tenantId) {
          args.push('--tenant', tenantId);
        }
        let result;
        try {
          result = await deps.runCli(deps.azureCliPath, args, deps.env);
        } catch (err) {
          const e = err as NodeJS.ErrnoException & { stderr?: string };
          if (e.code === 'ENOENT') {
            throw new AuthError(
              `The Azure CLI was not found at "${deps.azureCliPath}". Install it, or set genieStudio.azureCliPath.`,
              'ENOENT',
            );
          }
          throw new AuthError(redact(`az account get-access-token failed: ${(e.stderr ?? '').trim() || e.message}`));
        }
        return parseAzureCliToken(result.stdout, deps.now());
      },
      undefined,
      deps.now,
    );
  }

  getToken(options?: TokenOptions): Promise<string> {
    return this.cache.get(options?.force);
  }
}
