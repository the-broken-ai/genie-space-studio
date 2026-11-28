import * as vscode from 'vscode';
import { GenieSpaceMeta, SPACE_FILE_SUFFIX } from '../core/space/meta';
import { readSpaceMeta } from './files';

/** A local space file and its sidecar. */
export interface LocalLink {
  uri: vscode.Uri;
  meta: GenieSpaceMeta;
}

/** Key for matching a sidecar (or tree space) to a remote space. Hosts are case-insensitive. */
export function linkKey(host: string, spaceId: string): string {
  return `${host.trim().replace(/\/+$/, '').toLowerCase()}\u0000${spaceId}`;
}

/** Every `*.geniespace.json` in the workspace, outside build and dependency folders. */
export async function findSpaceFiles(): Promise<vscode.Uri[]> {
  const files = await vscode.workspace.findFiles(
    `**/*${SPACE_FILE_SUFFIX}`,
    '**/{node_modules,.git,dist,out,.vscode-test}/**',
  );
  return files.sort((a, b) => a.fsPath.localeCompare(b.fsPath));
}

/** Reads every sidecar once and builds a lookup keyed by host + space id. */
export async function readLocalLinks(): Promise<Map<string, LocalLink>> {
  const links = new Map<string, LocalLink>();
  for (const uri of await findSpaceFiles()) {
    const meta = await readSpaceMeta(uri).catch(() => undefined);
    if (meta) {
      links.set(linkKey(meta.host, meta.spaceId), { uri, meta });
    }
  }
  return links;
}

export async function findLinkedFile(host: string, spaceId: string): Promise<vscode.Uri | undefined> {
  const links = await readLocalLinks();
  return links.get(linkKey(host, spaceId))?.uri;
}

/** Short relative time such as "5 min ago", used for space descriptions. */
export function relativeTime(iso: string | undefined, now = Date.now()): string {
  if (!iso) {
    return '';
  }
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return iso;
  }
  const minutes = Math.max(0, Math.round((now - parsed) / 60_000));
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} h ago`;
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return `${days} d ago`;
  }
  return new Date(parsed).toISOString().slice(0, 10);
}
