import * as vscode from 'vscode';
import { DatabricksApiError } from '../../core/api/genieClient';
import type { GenieSpace } from '../../core/api/types';
import { formatGeniespaceFile, parseSerializedSpace } from '../../core/space/serializedSpace';
import { spaceOutline, itemCountLabel, type OutlineLeaf, type OutlineSection } from '../../core/tree/spaceOutline';
import type { ProfileChoice } from '../authManager';
import { findLinkedFile, linkKey, readLocalLinks, relativeTime, type LocalLink } from '../localSpaces';
import type { Studio } from '../studio';

/** Discriminators make the nodes inspectable from the extension tests without instanceof. */
export class ProfileNode {
  readonly kind = 'profile';
  constructor(
    readonly profile: ProfileChoice,
    readonly active: boolean,
  ) {}
}

export class ProfileErrorNode {
  readonly kind = 'profileError';
  constructor(
    readonly profileName: string,
    readonly message: string,
  ) {}
}

export class SpaceNode {
  readonly kind = 'space';
  remoteText: string | undefined;
  constructor(
    readonly profileName: string,
    readonly host: string,
    readonly space: GenieSpace,
    readonly linked: LocalLink | undefined,
  ) {}

  get spaceId(): string {
    return this.space.space_id ?? '';
  }

  get title(): string {
    return this.space.title || this.space.space_id || 'Untitled space';
  }
}

export class CategoryNode {
  readonly kind = 'category';
  constructor(
    readonly parent: SpaceNode,
    readonly section: OutlineSection,
  ) {}
}

export class LeafNode {
  readonly kind = 'leaf';
  constructor(
    readonly parent: SpaceNode,
    readonly leaf: OutlineLeaf,
  ) {}
}

export class InfoNode {
  readonly kind = 'info';
  constructor(
    readonly label: string,
    readonly message: string,
    readonly icon: string,
    readonly command?: vscode.Command,
  ) {}
}

export type WorkspaceTreeNode = ProfileNode | ProfileErrorNode | SpaceNode | CategoryNode | LeafNode | InfoNode;

type ConfigEntry =
  | { kind: 'outline'; text: string; sections: OutlineSection[] }
  | { kind: 'error'; message: string };

const AUTH_HINTS: Record<string, string> = {
  pat: 'personal access token from the profile',
  'oauth-m2m': 'OAuth machine-to-machine (client id + secret)',
  'azure-client-secret': 'Azure service principal (client secret)',
  'azure-cli': 'Azure CLI login',
  cli: 'Databricks CLI login (databricks auth token)',
};

function permissionDenied(err: unknown): boolean {
  if (!(err instanceof DatabricksApiError)) {
    return false;
  }
  return err.status === 403 || /PERMISSION_DENIED/.test(`${err.errorCode ?? ''} ${err.message}`);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The "Workspaces" tree: profiles → spaces (lazy, cached) → configuration categories → leaves.
 * Configuration is fetched with include_serialized_space on expand, so a tree refresh is the only
 * thing that re-reads the workspace.
 */
export class WorkspacesTree implements vscode.TreeDataProvider<WorkspaceTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<WorkspaceTreeNode | undefined>();
  private readonly spacesByProfile = new Map<string, GenieSpace[]>();
  private readonly errorsByProfile = new Map<string, string>();
  private readonly configs = new Map<string, ConfigEntry>();
  private links: Map<string, LocalLink> | undefined;

  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly studio: Studio) {}

  refresh(): void {
    this.spacesByProfile.clear();
    this.errorsByProfile.clear();
    this.configs.clear();
    this.links = undefined;
    this.emitter.fire(undefined);
  }

  getTreeItem(node: WorkspaceTreeNode): vscode.TreeItem {
    switch (node.kind) {
      case 'profile':
        return this.profileItem(node);
      case 'profileError': {
        const item = new vscode.TreeItem('Databricks connection failed', vscode.TreeItemCollapsibleState.None);
        item.id = `profile-error:${node.profileName}`;
        item.description = node.message.length > 90 ? `${node.message.slice(0, 89)}…` : node.message;
        item.tooltip = node.message;
        item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground'));
        item.contextValue = 'profileError';
        item.command = { command: 'genieStudio.showLog', title: 'Show Log' };
        return item;
      }
      case 'space':
        return this.spaceItem(node);
      case 'category': {
        const item = new vscode.TreeItem(node.section.label, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `category:${node.parent.profileName}:${node.parent.spaceId}:${node.section.key}`;
        item.description = itemCountLabel(node.section.leaves.length);
        item.iconPath = new vscode.ThemeIcon(node.section.icon);
        item.contextValue = 'category';
        item.tooltip = `${node.section.label}: ${itemCountLabel(node.section.leaves.length)}`;
        return item;
      }
      case 'leaf':
        return this.leafItem(node);
      case 'info': {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon(node.icon, new vscode.ThemeColor('errorForeground'));
        item.tooltip = node.message;
        item.description = 'chat still works';
        item.command = node.command;
        return item;
      }
    }
  }

  async getChildren(node?: WorkspaceTreeNode): Promise<WorkspaceTreeNode[]> {
    if (!node) {
      return this.profiles();
    }
    switch (node.kind) {
      case 'profile':
        return this.profileChildren(node);
      case 'space':
        return this.spaceChildren(node);
      case 'category':
        return node.section.leaves.map((leaf) => new LeafNode(node.parent, leaf));
      case 'profileError':
      case 'leaf':
      case 'info':
        return [];
    }
  }

  /** The node the tests and commands use for a space, with its current link state. */
  async spaceNode(profileName: string, host: string, space: GenieSpace): Promise<SpaceNode> {
    const links = await this.localLinks();
    const spaceId = space.space_id ?? '';
    return new SpaceNode(profileName, host, space, links.get(linkKey(host, spaceId)));
  }

  private profileItem(node: ProfileNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.profile.label, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `profile:${node.profile.name}`;
    const host = node.profile.host ?? node.profile.description;
    item.description = node.active ? `${host} · active` : host;
    item.contextValue = node.active ? 'profile.active' : 'profile';
    const auth = node.profile.authKind ? AUTH_HINTS[node.profile.authKind] ?? node.profile.authKind : 'unknown auth';
    const tooltip = new vscode.MarkdownString(
      [
        `**${node.profile.label}**`,
        host ? `Host: ${host}` : undefined,
        `Auth: ${auth}`,
        node.active ? 'Active profile' : undefined,
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    item.tooltip = tooltip;
    item.iconPath = node.active
      ? new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.green'))
      : new vscode.ThemeIcon('account');
    return item;
  }

  private spaceItem(node: SpaceNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.title, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `space:${node.profileName}:${node.spaceId}`;
    item.description = relativeTime(node.space.update_time);
    item.iconPath = new vscode.ThemeIcon('sparkle');
    item.contextValue = node.linked ? 'space.linked' : 'space';
    item.tooltip = new vscode.MarkdownString(
      [
        `**${node.title}**`,
        node.space.description,
        `Space ID: \`${node.spaceId || 'unknown'}\``,
        `Warehouse: \`${node.space.warehouse_id ?? 'unknown'}\``,
        node.linked ? `Linked file: \`${vscode.workspace.asRelativePath(node.linked.uri)}\`` : undefined,
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    return item;
  }

  private leafItem(node: LeafNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.leaf.label, vscode.TreeItemCollapsibleState.None);
    item.id = `leaf:${node.parent.profileName}:${node.parent.spaceId}:${node.leaf.key}`;
    item.description = node.leaf.description;
    item.iconPath = new vscode.ThemeIcon(node.leaf.icon);
    item.contextValue = 'leaf';
    const tooltip = new vscode.MarkdownString(node.leaf.tooltip);
    tooltip.supportHtml = false;
    item.tooltip = tooltip;
    item.command = {
      command: 'genieStudio.openTreeItem',
      title: 'Open in Remote Configuration',
      arguments: [node],
    };
    return item;
  }

  private async profiles(): Promise<WorkspaceTreeNode[]> {
    let profiles: ProfileChoice[];
    try {
      profiles = await this.studio.auth.listProfiles();
    } catch (err) {
      return [new InfoNode('Could not read Databricks profiles', errorText(err), 'error')];
    }
    const selected = this.studio.auth.activeProfile;
    return profiles.map((profile) => new ProfileNode(profile, profile.name === selected));
  }

  private async profileChildren(node: ProfileNode): Promise<WorkspaceTreeNode[]> {
    const cached = this.spacesByProfile.get(node.profile.name);
    if (cached) {
      return this.spaceNodes(node, cached);
    }
    const cachedError = this.errorsByProfile.get(node.profile.name);
    if (cachedError) {
      return [new ProfileErrorNode(node.profile.name, cachedError)];
    }
    try {
      const client = await this.studio.auth.client(node.profile.name);
      const spaces = await client.listAllSpaces();
      this.spacesByProfile.set(node.profile.name, spaces);
      return this.spaceNodes(node, spaces);
    } catch (err) {
      const message = errorText(err);
      this.errorsByProfile.set(node.profile.name, message);
      return [new ProfileErrorNode(node.profile.name, message)];
    }
  }

  private async spaceNodes(node: ProfileNode, spaces: GenieSpace[]): Promise<WorkspaceTreeNode[]> {
    const links = await this.localLinks();
    const host = node.profile.host ?? '';
    return spaces.map(
      (space) => new SpaceNode(node.profile.name, host, space, links.get(linkKey(host, space.space_id ?? ''))),
    );
  }

  private async spaceChildren(node: SpaceNode): Promise<WorkspaceTreeNode[]> {
    if (!node.spaceId) {
      return [];
    }
    const key = `${node.profileName}\u0000${node.spaceId}`;
    let entry = this.configs.get(key);
    if (!entry) {
      try {
        const client = await this.studio.auth.client(node.profileName);
        const space = await client.getSpace(node.spaceId, true);
        if (!space.serialized_space) {
          entry = { kind: 'error', message: 'Databricks did not return serialized_space.' };
        } else {
          node.remoteText = formatGeniespaceFile(parseSerializedSpace(space.serialized_space));
          entry = {
            kind: 'outline',
            text: node.remoteText,
            sections: spaceOutline(parseSerializedSpace(space.serialized_space)),
          };
        }
      } catch (err) {
        entry = { kind: 'error', message: permissionDenied(err) ? 'permission' : errorText(err) };
        if (entry.message !== 'permission') {
          this.studio.output.warn(`Could not load the configuration of ${node.title}: ${entry.message}`);
        }
      }
      this.configs.set(key, entry);
    }
    if (entry.kind === 'error') {
      if (entry.message === 'permission') {
        return [
          new InfoNode(
            'Configuration needs CAN EDIT permission',
            'Retrieving serialized_space requires CAN EDIT on the space. Chat and benchmarks still work.',
            'lock',
            {
              command: 'genieStudio.openChat',
              title: 'Open Chat',
              arguments: [node],
            },
          ),
        ];
      }
      return [new InfoNode('Could not load the configuration', entry.message, 'error')];
    }
    node.remoteText = entry.text;
    return entry.sections.map((section) => new CategoryNode(node, section));
  }

  private async localLinks(): Promise<Map<string, LocalLink>> {
    if (!this.links) {
      this.links = await readLocalLinks().catch(() => new Map<string, LocalLink>());
    }
    return this.links;
  }

  /** Resolves the linked local file for a space, for the chat's trusted-SQL action. */
  async linkedFile(host: string, spaceId: string): Promise<vscode.Uri | undefined> {
    return (await this.localLinks()).get(linkKey(host, spaceId))?.uri ?? findLinkedFile(host, spaceId);
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
