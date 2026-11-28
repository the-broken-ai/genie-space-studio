import { execFile } from 'node:child_process';
import * as os from 'node:os';
import * as vscode from 'vscode';
import { GenieClient } from '../core/api/genieClient';
import { resolveCliPath } from '../core/auth/cliPath';
import { createHostPatAuth, createProfileAuth } from '../core/auth/index';
import { autoSelectProfile } from '../core/auth/profileSelection';
import { DatabricksProfile, ProfileAuthKind, profileAuthKind, readProfiles } from '../core/auth/databrickscfg';
import { AuthDeps, AuthProvider, normalizeHost, RunCli } from '../core/auth/types';
import { USER_AGENT } from '../core/version';
import type { StudioSettings } from './studio';

export const PROFILE_STATE_KEY = 'genieStudio.profile';
export const PAT_HOSTS_KEY = 'genieStudio.patHosts';
const PAT_SECRET_PREFIX = 'genieStudio.pat.';

export interface PatHost {
  /** `host:<hostname>`, the name of the virtual profile. */
  name: string;
  host: string;
}

export interface ProfileChoice {
  name: string;
  label: string;
  description: string;
  source: 'cli' | 'pat';
  /** Normalized workspace URL, when the profile has one. */
  host?: string;
  authKind?: ProfileAuthKind;
}

/** Human-readable auth kind for tooltips; never includes a secret. */
export function authKindLabel(kind: ProfileAuthKind | undefined): string {
  switch (kind) {
    case 'pat':
      return 'personal access token';
    case 'oauth-m2m':
      return 'OAuth machine-to-machine';
    case 'azure-client-secret':
      return 'Azure service principal';
    case 'azure-cli':
      return 'Azure CLI';
    case 'cli':
      return 'Databricks CLI login';
    default:
      return 'unknown auth';
  }
}

function safeHost(value: string | undefined): string | undefined {
  if (!value?.trim()) {
    return undefined;
  }
  try {
    return normalizeHost(value);
  } catch {
    return value.trim();
  }
}

/** Runs a CLI without a shell. execFile rejects with ENOENT when the binary is missing. */
const runCli: RunCli = (file, args, env) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { env, timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stderr }));
        return;
      }
      resolve({ stdout, stderr });
    });
  });

export class AuthManager implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  private autoProfile: string | undefined;

  /** Fires when the selected profile changes, so the status bar and trees can refresh. */
  readonly onDidChangeProfile = this.emitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly settings: () => StudioSettings,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  get deps(): AuthDeps {
    const settings = this.settings();
    return {
      fetchFn: (input, init) => fetch(input, init),
      now: () => Date.now(),
      runCli,
      databricksCliPath: resolveCliPath(settings.databricksCliPath, 'databricks', process.platform),
      azureCliPath: resolveCliPath(settings.azureCliPath, 'azure', process.platform),
      env: process.env,
      homeDir: os.homedir(),
    };
  }

  /** The profile the user picked. Auto-selection is never stored here. */
  get selectedProfile(): string | undefined {
    return this.context.workspaceState.get<string>(PROFILE_STATE_KEY);
  }

  /** The profile in use: an explicit choice, otherwise the auto-selected fallback. */
  get activeProfile(): string | undefined {
    return this.selectedProfile ?? this.autoProfile;
  }

  /**
   * Recomputes the fallback profile used when the user has not picked one: DATABRICKS_CONFIG_PROFILE,
   * then DEFAULT, then the only profile. Only the fallback changes; nothing is persisted.
   */
  async refreshAutoProfile(): Promise<void> {
    if (this.selectedProfile) {
      this.autoProfile = undefined;
      return;
    }
    this.autoProfile = autoSelectProfile(await this.listProfiles(), process.env);
  }

  async selectProfile(name: string | undefined): Promise<void> {
    await this.context.workspaceState.update(PROFILE_STATE_KEY, name);
    this.autoProfile = undefined;
    this.emitter.fire();
  }

  patHosts(): PatHost[] {
    return this.context.globalState.get<PatHost[]>(PAT_HOSTS_KEY, []);
  }

  async listProfiles(): Promise<ProfileChoice[]> {
    const choices: ProfileChoice[] = [];
    for (const host of this.patHosts()) {
      choices.push({
        name: host.name,
        label: host.name,
        description: host.host,
        source: 'pat',
        host: safeHost(host.host),
        authKind: 'pat',
      });
    }
    let profiles: DatabricksProfile[];
    try {
      profiles = await readProfiles(process.env, os.homedir());
    } catch (err) {
      this.output.warn(`Could not read the Databricks CLI config: ${err instanceof Error ? err.message : String(err)}`);
      profiles = [];
    }
    for (const profile of profiles) {
      const host = safeHost(profile.values.host);
      choices.push({
        name: profile.name,
        label: profile.name,
        description: host ? `${host} · ${profile.file}` : `no host in ${profile.file}`,
        source: 'cli',
        host,
        authKind: profileAuthKind(profile.values),
      });
    }
    return choices;
  }

  async resolveProvider(profileName?: string): Promise<AuthProvider> {
    const name = profileName ?? this.activeProfile;
    if (!name) {
      throw new Error('No Databricks workspace selected. Run "Genie: Select Workspace Profile" first.');
    }
    const pat = this.patHosts().find((host) => host.name === name);
    if (pat) {
      const token = await this.context.secrets.get(this.secretKey(pat.name));
      if (!token) {
        throw new Error(`No personal access token is stored for ${pat.host}. Reconnect with "Genie: Select Workspace Profile".`);
      }
      return createHostPatAuth(pat.host, token);
    }
    return createProfileAuth(name, this.deps);
  }

  async connectWithHostAndPat(hostInput: string, token: string): Promise<{ name: string; host: string }> {
    const host = normalizeHost(hostInput);
    const name = `host:${new URL(host).host}`;
    await this.context.secrets.store(this.secretKey(name), token);
    const hosts = this.patHosts().filter((entry) => entry.name !== name);
    hosts.push({ name, host });
    await this.context.globalState.update(PAT_HOSTS_KEY, hosts);
    await this.selectProfile(name);
    return { name, host };
  }

  async signOut(name: string): Promise<void> {
    await this.context.secrets.delete(this.secretKey(name));
    await this.context.globalState.update(
      PAT_HOSTS_KEY,
      this.patHosts().filter((entry) => entry.name !== name),
    );
    if (this.activeProfile === name || this.autoProfile === name) {
      await this.selectProfile(undefined);
    }
  }

  async client(profileName?: string): Promise<GenieClient> {
    const provider = await this.resolveProvider(profileName);
    const settings = this.settings();
    return new GenieClient({
      host: provider.host,
      getToken: (force) => provider.getToken({ force }),
      fetchFn: (input, init) => fetch(input, init),
      timeoutMs: settings.requestTimeoutSeconds * 1000,
      userAgent: USER_AGENT,
      now: () => Date.now(),
      onLog: (entry) => {
        const line = `${entry.method} ${entry.path}${entry.status !== undefined ? ` → ${entry.status}` : ''}${
          entry.durationMs !== undefined ? ` (${entry.durationMs} ms)` : ''
        }${entry.error ? ` ${entry.error}` : ''}`;
        this.output.debug(line);
      },
    });
  }

  private secretKey(name: string): string {
    return `${PAT_SECRET_PREFIX}${name}`;
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
