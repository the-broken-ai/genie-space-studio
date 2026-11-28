import * as vscode from 'vscode';
import { locateJsonPath } from '../core/space/jsonPath';
import { formatGeniespaceFile, parseSerializedSpace } from '../core/space/serializedSpace';
import type { Studio } from '../vscode/studio';
import { leafNodeFromArg, withProgress } from './helpers';

export async function refreshWorkspaces(studio: Studio): Promise<void> {
  studio.refreshViews();
}

/** Leaf click: opens the remote canonical JSON at the item's range. */
export async function openTreeItem(studio: Studio, arg?: unknown): Promise<void> {
  const node = leafNodeFromArg(arg);
  if (!node) {
    throw new Error('Open a configuration item from the Workspaces view.');
  }
  let text = node.parent.remoteText;
  if (!text) {
    const client = await studio.auth.client(node.parent.profileName);
    const space = await client.getSpace(node.parent.spaceId, true);
    if (!space.serialized_space) {
      throw new Error('Databricks did not return serialized_space for this space.');
    }
    text = formatGeniespaceFile(parseSerializedSpace(space.serialized_space));
  }
  const uri = vscode.Uri.parse(
    `genie-remote:/${encodeURIComponent(node.parent.spaceId)}.geniespace.json`,
  );
  studio.documents.set(uri, text);
  const document = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(document, { preview: true });
  const range = locateJsonPath(text, node.leaf.jsonPath);
  if (range) {
    const selection = new vscode.Range(document.positionAt(range.start), document.positionAt(range.end));
    editor.selection = new vscode.Selection(selection.start, selection.end);
    editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
}

export async function checkSyncStatus(studio: Studio): Promise<void> {
  await withProgress('Checking sync status', () => studio.localSpacesTree.checkSyncStatus());
}
