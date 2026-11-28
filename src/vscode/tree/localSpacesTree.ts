import * as path from 'node:path';
import * as vscode from 'vscode';
import { contentHash, GenieSpaceMeta } from '../../core/space/meta';
import { formatGeniespaceFile, parseSerializedSpace } from '../../core/space/serializedSpace';
import { findSpaceFiles } from '../localSpaces';
import { readSpaceMeta, readTextFile } from '../files';
import type { Studio } from '../studio';

export type SyncState = 'unknown' | 'in-sync' | 'local-changes' | 'remote-changed' | 'conflict';

const SYNC_LABELS: Record<SyncState, string> = {
  unknown: '',
  'in-sync': 'in sync',
  'local-changes': 'local changes',
  'remote-changed': 'remote changed',
  conflict: 'conflict',
};

const SYNC_ICONS: Record<SyncState, { icon: string; color?: string }> = {
  unknown: { icon: 'link' },
  'in-sync': { icon: 'check', color: 'charts.green' },
  'local-changes': { icon: 'edit', color: 'charts.yellow' },
  'remote-changed': { icon: 'cloud-download', color: 'charts.blue' },
  conflict: { icon: 'warning', color: 'charts.orange' },
};

export class LocalFileNode {
  readonly kind = 'localFile';
  constructor(
    readonly uri: vscode.Uri,
    readonly meta: GenieSpaceMeta | undefined,
    readonly sync: SyncState,
    readonly note?: string,
  ) {}
}

/**
 * The "Local Spaces" view. Files are found by glob and kept current with a watcher; sync states are
 * only computed by the explicit "Check Sync Status" action so the API is not called on every refresh.
 */
export class LocalSpacesTree implements vscode.TreeDataProvider<LocalFileNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<LocalFileNode | undefined>();
  private readonly disposables: vscode.Disposable[] = [];
  private nodes: LocalFileNode[] | undefined;

  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly studio: Studio) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{geniespace,genie-meta}.json');
    this.disposables.push(
      watcher,
      watcher.onDidCreate(() => this.refresh()),
      watcher.onDidChange(() => this.refresh()),
      watcher.onDidDelete(() => this.refresh()),
    );
  }

  refresh(): void {
    this.nodes = undefined;
    this.emitter.fire(undefined);
  }

  getTreeItem(node: LocalFileNode): vscode.TreeItem {
    const item = new vscode.TreeItem(path.basename(node.uri.fsPath), vscode.TreeItemCollapsibleState.None);
    item.id = node.uri.toString();
    const location = node.meta ? `${node.meta.title || node.meta.spaceId} · ${node.meta.profile || 'unknown profile'}` : 'not linked';
    item.description = node.sync === 'unknown' ? location : `${location} · ${SYNC_LABELS[node.sync]}`;
    item.tooltip = [
      vscode.workspace.asRelativePath(node.uri),
      node.meta ? `Space: ${node.meta.spaceId}\nHost: ${node.meta.host}\nProfile: ${node.meta.profile}` : undefined,
      node.sync !== 'unknown' ? `Sync: ${SYNC_LABELS[node.sync]}` : undefined,
      node.note,
    ]
      .filter(Boolean)
      .join('\n');
    const icon = node.meta ? SYNC_ICONS[node.sync] : { icon: 'circle-slash' };
    item.iconPath = new vscode.ThemeIcon(
      icon.icon,
      'color' in icon && icon.color ? new vscode.ThemeColor(icon.color) : undefined,
    );
    item.contextValue = node.meta ? 'localFile.linked' : 'localFile';
    item.command = { command: 'vscode.open', title: 'Open', arguments: [node.uri] };
    return item;
  }

  async getChildren(node?: LocalFileNode): Promise<LocalFileNode[]> {
    if (node) {
      return [];
    }
    if (!this.nodes) {
      this.nodes = await this.load();
    }
    return this.nodes;
  }

  /** Computes in sync / local changes / remote changed / conflict for every linked file. */
  async checkSyncStatus(): Promise<void> {
    const current = this.nodes ?? (await this.load());
    const next: LocalFileNode[] = [];
    for (const node of current) {
      if (!node.meta) {
        next.push(node);
        continue;
      }
      try {
        next.push(await this.computeState(node.uri, node.meta));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.studio.output.warn(`Could not check sync status for ${vscode.workspace.asRelativePath(node.uri)}: ${message}`);
        next.push(new LocalFileNode(node.uri, node.meta, 'unknown', `Could not check: ${message}`));
      }
    }
    this.nodes = next;
    this.emitter.fire(undefined);
  }

  /** The linked file for a remote space, if any. */
  async linkedFileFor(host: string, spaceId: string): Promise<vscode.Uri | undefined> {
    const nodes = this.nodes ?? (await this.load());
    return nodes.find(
      (node) => node.meta && node.meta.spaceId === spaceId && node.meta.host.toLowerCase() === host.toLowerCase(),
    )?.uri;
  }

  private async load(): Promise<LocalFileNode[]> {
    const nodes: LocalFileNode[] = [];
    for (const uri of await findSpaceFiles()) {
      const meta = await readSpaceMeta(uri).catch(() => undefined);
      nodes.push(new LocalFileNode(uri, meta, 'unknown'));
    }
    return nodes;
  }

  private async computeState(uri: vscode.Uri, meta: GenieSpaceMeta): Promise<LocalFileNode> {
    const localText = await readTextFile(uri);
    if (localText === undefined) {
      return new LocalFileNode(uri, meta, 'unknown', 'The file could not be read.');
    }
    let canonicalLocal: string | undefined;
    try {
      canonicalLocal = formatGeniespaceFile(parseSerializedSpace(localText));
    } catch {
      return new LocalFileNode(uri, meta, 'local-changes', 'The file is not valid JSON.');
    }
    const client = await this.studio.auth.client(meta.profile || undefined);
    const remote = await client.getSpace(meta.spaceId, true);
    if (!remote.serialized_space) {
      return new LocalFileNode(uri, meta, 'unknown', 'The remote configuration needs CAN EDIT permission.');
    }
    const canonicalRemote = formatGeniespaceFile(parseSerializedSpace(remote.serialized_space));
    const localChanged = meta.contentHash ? contentHash(localText) !== meta.contentHash : canonicalLocal !== canonicalRemote;
    const remoteChanged = Boolean(meta.etag && remote.etag && meta.etag !== remote.etag);
    const state: SyncState = localChanged
      ? remoteChanged
        ? 'conflict'
        : 'local-changes'
      : remoteChanged
        ? 'remote-changed'
        : 'in-sync';
    return new LocalFileNode(uri, meta, state);
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.emitter.dispose();
  }
}
