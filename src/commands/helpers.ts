import * as vscode from 'vscode';
import type { GenieClient } from '../core/api/genieClient';
import type { GenieSpace, Warehouse } from '../core/api/types';
import { describeStatus } from '../core/chat/chatSession';
import { openVirtualDocument, type VirtualScheme } from '../vscode/documents';
import { activeSpaceDocument, readSpaceMeta } from '../vscode/files';
import type { Studio } from '../vscode/studio';

export interface SpaceTarget {
  spaceId: string;
  title: string;
  profileName?: string;
  host?: string;
}

/** A space tree node, described structurally so commands also work with the test API's nodes. */
interface SpaceNodeLike {
  kind: 'space';
  spaceId: string;
  title: string;
  profileName: string;
  host: string;
}

interface LocalFileNodeLike {
  kind: 'localFile';
  uri: vscode.Uri;
  meta?: { spaceId?: string; title?: string; profile?: string; host?: string };
}

interface LeafNodeLike {
  kind: 'leaf';
  parent: SpaceNodeLike & { remoteText?: string };
  leaf: { jsonPath: string; label: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function spaceNodeFromArg(arg: unknown): SpaceNodeLike | undefined {
  if (!isRecord(arg) || arg.kind !== 'space' || typeof arg.spaceId !== 'string') {
    return undefined;
  }
  return {
    kind: 'space',
    spaceId: arg.spaceId,
    title: typeof arg.title === 'string' ? arg.title : arg.spaceId,
    profileName: typeof arg.profileName === 'string' ? arg.profileName : '',
    host: typeof arg.host === 'string' ? arg.host : '',
  };
}

export function localFileNodeFromArg(arg: unknown): LocalFileNodeLike | undefined {
  if (!isRecord(arg) || arg.kind !== 'localFile' || !(arg.uri instanceof vscode.Uri)) {
    return undefined;
  }
  return {
    kind: 'localFile',
    uri: arg.uri,
    meta: isRecord(arg.meta)
      ? {
          spaceId: typeof arg.meta.spaceId === 'string' ? arg.meta.spaceId : undefined,
          title: typeof arg.meta.title === 'string' ? arg.meta.title : undefined,
          profile: typeof arg.meta.profile === 'string' ? arg.meta.profile : undefined,
          host: typeof arg.meta.host === 'string' ? arg.meta.host : undefined,
        }
      : undefined,
  };
}

export function leafNodeFromArg(arg: unknown): LeafNodeLike | undefined {
  if (!isRecord(arg) || arg.kind !== 'leaf' || !isRecord(arg.parent) || !isRecord(arg.leaf)) {
    return undefined;
  }
  const parent = spaceNodeFromArg(arg.parent);
  if (!parent || typeof arg.leaf.jsonPath !== 'string') {
    return undefined;
  }
  return {
    kind: 'leaf',
    parent: { ...parent, remoteText: typeof arg.parent.remoteText === 'string' ? arg.parent.remoteText : undefined },
    leaf: {
      jsonPath: arg.leaf.jsonPath,
      label: typeof arg.leaf.label === 'string' ? arg.leaf.label : 'Configuration item',
    },
  };
}

export function statusLabel(status: string): string {
  return describeStatus(status);
}

interface SpacePick extends vscode.QuickPickItem {
  space: GenieSpace;
}

interface WarehousePick extends vscode.QuickPickItem {
  warehouse: Warehouse;
}

export async function pickSpace(
  client: GenieClient,
  title = 'Select a Genie space',
  progressTitle = 'Loading Genie spaces',
): Promise<GenieSpace | undefined> {
  const spaces = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: progressTitle },
    () => client.listAllSpaces(),
  );
  if (spaces.length === 0) {
    void vscode.window.showInformationMessage('No Genie spaces were found in this workspace.');
    return undefined;
  }
  const items: SpacePick[] = spaces.map((space) => ({
    label: space.title || space.space_id || 'Untitled space',
    description: space.description,
    detail: `${space.space_id ?? 'unknown id'} · updated ${space.update_time ?? 'unknown'}`,
    space,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    title,
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return picked?.space;
}

export async function pickWarehouse(
  client: GenieClient,
  title = 'Select a SQL warehouse',
): Promise<Warehouse | undefined> {
  const response = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Loading SQL warehouses' },
    () => client.listWarehouses(),
  );
  const warehouses = (response.warehouses ?? []).filter(
    (warehouse): warehouse is Warehouse & { id: string } => typeof warehouse.id === 'string' && warehouse.id.length > 0,
  );
  if (warehouses.length === 0) {
    void vscode.window.showWarningMessage('No SQL warehouses are available to this identity.');
    return undefined;
  }
  const items: WarehousePick[] = warehouses.map((warehouse) => ({
    label: warehouse.name || warehouse.id,
    description: [warehouse.warehouse_type, warehouse.state].filter(Boolean).join(' · '),
    detail: warehouse.id,
    warehouse,
  }));
  const picked = await vscode.window.showQuickPick(items, { title, matchOnDetail: true });
  return picked?.warehouse;
}

export async function pickProfileName(studio: Studio, title: string): Promise<string | undefined> {
  const profiles = await studio.auth.listProfiles();
  if (profiles.length === 0) {
    throw new Error('No Databricks profiles found. Run "Genie: Select Workspace Profile" to add one.');
  }
  const picked = await vscode.window.showQuickPick(
    profiles.map((profile) => ({
      label: profile.label,
      description: profile.description,
      detail: profile.name === studio.auth.activeProfile ? 'current profile' : undefined,
      name: profile.name,
    })),
    { title },
  );
  return picked?.name;
}

/** The space behind a tree node, a local file or the active editor's sidecar. */
export async function targetFromArg(arg: unknown): Promise<SpaceTarget | undefined> {
  const node = spaceNodeFromArg(arg);
  if (node) {
    return { spaceId: node.spaceId, title: node.title, profileName: node.profileName, host: node.host };
  }
  const local = localFileNodeFromArg(arg);
  if (local?.meta?.spaceId) {
    return {
      spaceId: local.meta.spaceId,
      title: local.meta.title || local.meta.spaceId,
      profileName: local.meta.profile || undefined,
      host: local.meta.host || undefined,
    };
  }
  const document = activeSpaceDocument();
  if (document) {
    const meta = await readSpaceMeta(document.uri).catch(() => undefined);
    if (meta) {
      return { spaceId: meta.spaceId, title: meta.title || meta.spaceId, profileName: meta.profile || undefined, host: meta.host };
    }
  }
  return undefined;
}

/** The active file's space when it has a sidecar, otherwise a picked space. */
export async function resolveTargetSpace(client: GenieClient, arg?: unknown): Promise<SpaceTarget | undefined> {
  const fromArg = await targetFromArg(arg);
  if (fromArg) {
    return fromArg;
  }
  const space = await pickSpace(client);
  if (!space) {
    return undefined;
  }
  if (!space.space_id) {
    throw new Error('The workspace returned a Genie space without a space_id.');
  }
  return { spaceId: space.space_id, title: space.title || space.space_id };
}

/** Opens the document a tree node points at, or the active space file. */
export async function documentForArg(arg: unknown): Promise<vscode.TextDocument | undefined> {
  const local = localFileNodeFromArg(arg);
  if (local) {
    return vscode.workspace.openTextDocument(local.uri);
  }
  if (arg instanceof vscode.Uri) {
    return vscode.workspace.openTextDocument(arg);
  }
  return activeSpaceDocument();
}

export async function requireDocumentForArg(arg: unknown): Promise<vscode.TextDocument> {
  const document = await documentForArg(arg);
  if (!document) {
    throw new Error('Open a *.geniespace.json file or use the Local Spaces view first.');
  }
  return document;
}

/** Opens generated Markdown in a read-only virtual document. */
export async function openVirtualDocumentIn(
  studio: Studio,
  scheme: VirtualScheme,
  name: string,
  content: string,
): Promise<vscode.Uri> {
  return openVirtualDocument(studio.documents, scheme, name, content);
}

export function withProgress<T>(
  title: string,
  task: (progress: vscode.Progress<{ message?: string }>) => Promise<T>,
): Thenable<T> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, task);
}
