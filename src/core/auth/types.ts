/** The transport used for every HTTP call. Injected so core modules never depend on vscode. */
export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface CliResult {
  stdout: string;
  stderr: string;
}

/** Runs a CLI without a shell. Rejects with an error that carries `code` (ENOENT) and `stderr`. */
export type RunCli = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<CliResult>;

export interface AuthDeps {
  fetchFn: FetchFn;
  now: () => number;
  runCli: RunCli;
  databricksCliPath: string;
  azureCliPath: string;
  env: NodeJS.ProcessEnv;
  homeDir: string;
}

export interface TokenOptions {
  /** Skip any cached token and fetch a fresh one. */
  force?: boolean;
}

/** A workspace connection. Errors from getToken must already be redacted. */
export interface AuthProvider {
  /** Normalized workspace URL, for example https://dbc-1234.cloud.databricks.com */
  readonly host: string;
  /** One line for diagnostics and the status bar, never containing a secret. */
  readonly summary: string;
  getToken(options?: TokenOptions): Promise<string>;
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

/** Application ID of the Azure Databricks resource in Microsoft Entra ID. */
export const AZURE_DATABRICKS_APP_ID = '2ff814a6-3304-4ab8-85cb-cd0e6f879c1d';
export const AZURE_DATABRICKS_SCOPE = `${AZURE_DATABRICKS_APP_ID}/.default`;

/** Adds https:// when missing and drops any path, leaving scheme://host. */
export function normalizeHost(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new AuthError('A workspace URL is required.');
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new AuthError(`"${trimmed}" is not a valid workspace URL. Use https://<workspace>.cloud.databricks.com.`);
  }
  return `${url.protocol}//${url.host}`;
}
