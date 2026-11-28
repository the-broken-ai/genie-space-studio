import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  addExampleSql,
  formatGeniespaceFile,
  newId,
  parseSerializedSpace,
  SerializedSpace,
} from '../core/space/serializedSpace';
import {
  formatSpaceMeta,
  GenieSpaceMeta,
  metaPathFor,
  parseSpaceMeta,
  spaceFileNameFor,
  SPACE_FILE_SUFFIX,
} from '../core/space/meta';

export function isSpaceFile(uri: vscode.Uri): boolean {
  return uri.path.endsWith(SPACE_FILE_SUFFIX);
}

export function activeSpaceDocument(): vscode.TextDocument | undefined {
  const document = vscode.window.activeTextEditor?.document;
  return document && isSpaceFile(document.uri) ? document : undefined;
}

export function requireSpaceDocument(): vscode.TextDocument {
  const document = activeSpaceDocument();
  if (!document) {
    throw new Error(`Open a ${SPACE_FILE_SUFFIX} file first.`);
  }
  return document;
}

export function fullDocumentRange(document: vscode.TextDocument): vscode.Range {
  return new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
}

export async function readTextFile(uri: vscode.Uri): Promise<string | undefined> {
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(bytes).toString('utf8');
  } catch {
    return undefined;
  }
}

export async function writeTextFile(uri: vscode.Uri, text: string): Promise<void> {
  await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(uri.fsPath)));
  await vscode.workspace.fs.writeFile(uri, Buffer.from(text, 'utf8'));
}

export async function fileExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

export function workspaceFolderFor(uri?: vscode.Uri): vscode.WorkspaceFolder {
  const folder = (uri ? vscode.workspace.getWorkspaceFolder(uri) : undefined) ?? vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    throw new Error('Open a workspace folder first; Genie space files live inside the workspace.');
  }
  return folder;
}

/** `<workspace>/<spacesFolder>/<slug>.geniespace.json` */
export function spaceUriFor(title: string, spacesFolder: string, folder?: vscode.WorkspaceFolder): vscode.Uri {
  const target = folder ?? workspaceFolderFor(vscode.window.activeTextEditor?.document.uri);
  return vscode.Uri.joinPath(target.uri, ...spacesFolder.split('/').filter(Boolean), spaceFileNameFor(title));
}

export async function readSpaceMeta(spaceFile: vscode.Uri): Promise<GenieSpaceMeta | undefined> {
  const metaUri = vscode.Uri.file(metaPathFor(spaceFile.fsPath));
  const text = await readTextFile(metaUri);
  if (text === undefined) {
    return undefined;
  }
  return parseSpaceMeta(text);
}

export async function writeSpaceMeta(spaceFile: vscode.Uri, meta: GenieSpaceMeta): Promise<vscode.Uri> {
  const metaUri = vscode.Uri.file(metaPathFor(spaceFile.fsPath));
  await writeTextFile(metaUri, formatSpaceMeta(meta));
  return metaUri;
}

export async function writeSpaceFile(uri: vscode.Uri, space: SerializedSpace): Promise<void> {
  await writeTextFile(uri, formatGeniespaceFile(space));
}

export async function openAndShow(uri: vscode.Uri): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document);
  return document;
}

export function parseDocument(document: vscode.TextDocument): SerializedSpace {
  return parseSerializedSpace(document.getText());
}

/** Appends a trusted question + SQL to an open space document and saves it. */
export async function addExampleSqlToDocument(
  document: vscode.TextDocument,
  question: string,
  sql: string,
): Promise<void> {
  const space = parseSerializedSpace(document.getText());
  const next = addExampleSql(space, { id: newId(), question, sql });
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, fullDocumentRange(document), formatGeniespaceFile(next));
  if (!(await vscode.workspace.applyEdit(edit))) {
    throw new Error('Could not add the example to the space file.');
  }
  await document.save();
}
