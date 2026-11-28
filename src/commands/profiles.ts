import * as vscode from 'vscode';
import { redact } from '../core/auth/redact';
import { normalizeHost } from '../core/auth/types';
import type { ProfileChoice } from '../vscode/authManager';
import type { Studio } from '../vscode/studio';

type ProfileItem = vscode.QuickPickItem & {
  action: 'profile' | 'connect' | 'signout';
  profile?: ProfileChoice;
};

export async function connectWithPat(studio: Studio): Promise<void> {
  const host = await vscode.window.showInputBox({
    title: 'Databricks workspace URL',
    prompt: 'https://<workspace>.cloud.databricks.com',
    placeHolder: 'https://dbc-12345678-1234.cloud.databricks.com',
    ignoreFocusOut: true,
    validateInput: (value) => {
      try {
        normalizeHost(value);
        return undefined;
      } catch (err) {
        return err instanceof Error ? err.message : 'Enter a valid workspace URL.';
      }
    },
  });
  if (!host) {
    return;
  }
  const token = await vscode.window.showInputBox({
    title: 'Personal access token',
    prompt: 'Stored in VS Code SecretStorage, never in settings or files. The token needs CAN EDIT on spaces to pull and push.',
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : 'A token is required.'),
  });
  if (!token) {
    return;
  }
  const connected = await studio.auth.connectWithHostAndPat(host, token);
  studio.output.info(`Connected to ${connected.host} as ${connected.name}.`);
  void vscode.window.showInformationMessage(`Genie: connected to ${connected.host}.`);
}

async function signOut(studio: Studio): Promise<void> {
  const hosts = studio.auth.patHosts();
  if (hosts.length === 0) {
    void vscode.window.showInformationMessage('There are no host + PAT connections to sign out of.');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    hosts.map((host) => ({ label: host.name, description: host.host, name: host.name })),
    { title: 'Sign out of host' },
  );
  if (!picked) {
    return;
  }
  const confirmed = await vscode.window.showWarningMessage(
    `Remove the stored token for ${picked.description}?`,
    { modal: true },
    'Sign out',
  );
  if (confirmed !== 'Sign out') {
    return;
  }
  await studio.auth.signOut(picked.name);
  void vscode.window.showInformationMessage(`Removed the stored token for ${picked.description}.`);
}

export async function selectProfile(studio: Studio, arg?: unknown): Promise<void> {
  // A profile tree node selects that profile directly, without a QuickPick.
  if (arg && typeof arg === 'object') {
    const node = arg as { kind?: string; profile?: { name?: string } };
    if (node.kind === 'profile' && node.profile?.name) {
      const provider = await studio.auth.resolveProvider(node.profile.name);
      await studio.auth.selectProfile(node.profile.name);
      studio.output.info(`Using ${provider.host}: ${redact(provider.summary)}`);
      void vscode.window.showInformationMessage(`Genie: using ${provider.host} (${node.profile.name}).`);
      return;
    }
  }
  const profiles = await studio.auth.listProfiles();
  const items: ProfileItem[] = profiles.map((profile) => ({
    label: profile.label,
    description: profile.description,
    action: 'profile' as const,
    profile,
  }));
  items.push({ label: '$(add) Connect with host and PAT…', action: 'connect' });
  if (profiles.some((profile) => profile.source === 'pat')) {
    items.push({ label: '$(sign-out) Sign out of host…', action: 'signout' });
  }

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Genie: Select Workspace Profile',
    placeHolder: studio.auth.activeProfile
      ? `Current profile: ${studio.auth.activeProfile}`
      : 'Choose a Databricks CLI profile or connect with a token',
  });
  if (!picked) {
    return;
  }

  switch (picked.action) {
    case 'connect':
      await connectWithPat(studio);
      return;
    case 'signout':
      await signOut(studio);
      return;
    case 'profile': {
      const profile = picked.profile;
      if (!profile) {
        return;
      }
      const provider = await studio.auth.resolveProvider(profile.name);
      await studio.auth.selectProfile(profile.name);
      studio.output.info(`Using ${provider.host}: ${redact(provider.summary)}`);
      void vscode.window.showInformationMessage(`Genie: using ${provider.host} (${profile.name}).`);
      return;
    }
  }
}
