import { AzureCliAuth, AzureSpnAuth } from './azure';
import { DatabricksM2mAuth } from './databricksM2m';
import { DatabricksProfile, profileAuthKind, readProfiles } from './databrickscfg';
import { PatAuth } from './pat';
import { redact, registerSecret } from './redact';
import { CachedToken, jwtExpiry, parseTimestamp } from './tokenCache';
import { AuthDeps, AuthError, AuthProvider, normalizeHost, TokenOptions } from './types';

export class CliError extends AuthError {
  constructor(message: string, code?: string) {
    super(message, code);
    this.name = 'CliError';
  }
}

/** Parses the JSON printed by `databricks auth token`. */
export function parseCliToken(stdout: string, now: number): { token: string; expiresAt: number } {
  let json: { access_token?: string; expiry?: string };
  try {
    json = JSON.parse(stdout) as { access_token?: string; expiry?: string };
  } catch {
    throw new CliError(redact(`The Databricks CLI did not print JSON: ${stdout.slice(0, 300)}`));
  }
  if (!json.access_token) {
    throw new CliError('The Databricks CLI output has no access_token. Run "databricks auth login" for this profile.');
  }
  return {
    token: json.access_token,
    expiresAt: parseTimestamp(json.expiry) ?? jwtExpiry(json.access_token) ?? now + 10 * 60_000,
  };
}

/** Gets tokens by running `databricks auth token -p <profile>`. */
class CliTokenAuth implements AuthProvider {
  readonly summary: string;
  private readonly cache: CachedToken;

  constructor(
    readonly host: string,
    profile: DatabricksProfile,
    deps: Pick<AuthDeps, 'runCli' | 'now' | 'env' | 'databricksCliPath'>,
  ) {
    this.summary = `token from \`databricks auth token -p ${profile.name}\``;
    const env = { ...deps.env, DATABRICKS_CONFIG_FILE: profile.file };
    this.cache = new CachedToken(
      async () => {
        let result;
        try {
          result = await deps.runCli(deps.databricksCliPath, ['auth', 'token', '-p', profile.name], env);
        } catch (err) {
          const e = err as NodeJS.ErrnoException & { stderr?: string };
          if (e.code === 'ENOENT') {
            throw new CliError(
              `The Databricks CLI was not found at "${deps.databricksCliPath}". Install it, or set genieStudio.databricksCliPath.`,
              'ENOENT',
            );
          }
          const stderr = (e.stderr ?? '').trim();
          throw new CliError(redact(`databricks auth token -p ${profile.name} failed: ${stderr || e.message}`));
        }
        return parseCliToken(result.stdout, deps.now());
      },
      undefined,
      deps.now,
    );
  }

  getToken(options?: TokenOptions): Promise<string> {
    return this.cache.get(options?.force);
  }
}

/** Wraps a profile-backed provider so diagnostics always say which profile was used. */
class ProfileAuth implements AuthProvider {
  constructor(
    private readonly profile: DatabricksProfile,
    private readonly inner: AuthProvider,
  ) {}

  get host(): string {
    return this.inner.host;
  }

  get summary(): string {
    return `Databricks CLI profile "${this.profile.name}" (${this.profile.file}): ${this.inner.summary}`;
  }

  getToken(options?: TokenOptions): Promise<string> {
    return this.inner.getToken(options);
  }
}

/**
 * Creates the provider for a CLI profile. Profiles that carry service principal credentials, a PAT
 * or auth_type=azure-cli are signed in directly, so a profile meant for an SPN cannot quietly fall
 * back to someone's personal login. Everything else (usually `databricks auth login`) goes through
 * `databricks auth token`.
 */
export async function createProfileAuth(profileName: string, deps: AuthDeps): Promise<AuthProvider> {
  const profiles = await readProfiles(deps.env, deps.homeDir);
  const profile = profiles.find((p) => p.name === profileName);
  if (!profile) {
    throw new CliError(
      `Profile "${profileName}" was not found in ${
        profiles.length ? [...new Set(profiles.map((p) => p.file))].join(' or ') : '~/.databrickscfg'
      }.`,
    );
  }
  const v = profile.values;
  if (!v.host) {
    throw new CliError(`Profile "${profileName}" has no host. Add host = https://<workspace>.cloud.databricks.com.`);
  }
  const host = normalizeHost(v.host);
  let inner: AuthProvider;
  switch (profileAuthKind(v)) {
    case 'azure-client-secret':
      inner = new AzureSpnAuth(host, v.azure_tenant_id, v.azure_client_id, v.azure_client_secret, deps);
      break;
    case 'oauth-m2m':
      inner = new DatabricksM2mAuth(host, v.client_id, v.client_secret, deps);
      break;
    case 'azure-cli':
      inner = new AzureCliAuth(host, v.azure_tenant_id, deps);
      break;
    case 'pat':
      registerSecret(v.token);
      inner = new PatAuth(host, v.token, 'personal access token from the profile');
      break;
    default:
      inner = new CliTokenAuth(host, profile, deps);
  }
  return new ProfileAuth(profile, inner);
}

/** A virtual profile (`host:<hostname>`) backed by a token in VS Code SecretStorage. */
export function createHostPatAuth(host: string, token: string): AuthProvider {
  const normalized = normalizeHost(host);
  registerSecret(token);
  const hostname = new URL(normalized).host;
  return new PatAuth(normalized, token, `personal access token for host:${hostname}`);
}
