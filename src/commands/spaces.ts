import * as path from 'node:path';
import * as vscode from 'vscode';
import { etagConflict } from '../core/api/errors';
import { DatabricksApiError, GenieClient } from '../core/api/genieClient';
import type { GenieSpace } from '../core/api/types';
import { describeDiff, diffIsEmpty, diffSpaces, summarizeDiff } from '../core/space/diff';
import { contentHash, GenieSpaceMeta, META_FILE_SUFFIX } from '../core/space/meta';
import { planPushEtag } from '../core/space/push';
import {
  canonicalize,
  formatGeniespaceFile,
  parseSerializedSpace,
  SerializedSpace,
} from '../core/space/serializedSpace';
import { validateSpace } from '../core/space/validate';
import {
  activeSpaceDocument,
  fileExists,
  fullDocumentRange,
  openAndShow,
  readSpaceMeta,
  readTextFile,
  spaceUriFor,
  workspaceFolderFor,
  writeSpaceFile,
  writeSpaceMeta,
} from '../vscode/files';
import { readLocalLinks } from '../vscode/localSpaces';
import type { Studio } from '../vscode/studio';
import {
  documentForArg,
  localFileNodeFromArg,
  pickProfileName,
  pickSpace,
  pickWarehouse,
  requireDocumentForArg,
  resolveTargetSpace,
  spaceNodeFromArg,
  targetFromArg,
  withProgress,
} from './helpers';

function requireSerialized(space: GenieSpace, label: string): string {
  if (!space.serialized_space) {
    throw new Error(
      `Databricks did not return serialized_space for ${label}. include_serialized_space requires at least CAN EDIT permission on the space.`,
    );
  }
  return space.serialized_space;
}

function metaFor(
  space: GenieSpace,
  fallback: { spaceId: string; title: string },
  host: string,
  profile: string,
  localText: string,
): GenieSpaceMeta {
  const meta: GenieSpaceMeta = {
    spaceId: space.space_id ?? fallback.spaceId,
    title: space.title || fallback.title,
    warehouseId: space.warehouse_id ?? '',
    profile,
    host,
    pulledAt: new Date().toISOString(),
    contentHash: contentHash(localText),
  };
  if (space.description) {
    meta.description = space.description;
  }
  if (space.etag) {
    meta.etag = space.etag;
  }
  return meta;
}

/** Writes the formatted space and its sidecar, asking first when local edits would be lost. */
export async function pullSpaceToWorkspace(
  studio: Studio,
  client: GenieClient,
  space: GenieSpace,
  target?: vscode.Uri,
): Promise<vscode.Uri | undefined> {
  const spaceId = space.space_id;
  if (!spaceId) {
    throw new Error('The selected Genie space has no space_id.');
  }
  const title = space.title || spaceId;
  const remote = await withProgress(`Pulling "${title}"`, () => client.getSpace(spaceId, true));
  const serialized = requireSerialized(remote, `"${title}"`);
  const parsed = parseSerializedSpace(serialized);
  const formatted = formatGeniespaceFile(parsed);
  const targetUri = target ?? spaceUriFor(title, studio.settings.spacesFolder, workspaceFolderFor(undefined));

  if (await fileExists(targetUri)) {
    const existing = await readTextFile(targetUri);
    if (existing !== undefined && existing !== formatted) {
      const overwrite = await vscode.window.showWarningMessage(
        `${path.basename(targetUri.fsPath)} has local edits that differ from the remote space.`,
        {
          modal: true,
          detail: `Pulling "${title}" overwrites the file. Commit or stash your edits first if you want to keep them.`,
        },
        'Overwrite',
      );
      if (overwrite !== 'Overwrite') {
        return undefined;
      }
    }
  }

  await writeSpaceFile(targetUri, parsed);
  await writeSpaceMeta(
    targetUri,
    metaFor(remote, { spaceId, title }, client.host, studio.auth.activeProfile ?? '', formatted),
  );
  await openAndShow(targetUri);
  studio.localSpacesTree.refresh();
  studio.workspacesTree.refresh();
  void vscode.window.showInformationMessage(
    `Genie: pulled "${title}" to ${vscode.workspace.asRelativePath(targetUri)}.`,
  );
  return targetUri;
}

export async function pullSpace(studio: Studio, arg?: unknown): Promise<void> {
  const target = await targetFromArg(arg);
  if (target) {
    const client = await studio.auth.client(target.profileName);
    await pullSpaceToWorkspace(
      studio,
      client,
      { space_id: target.spaceId, title: target.title },
      localFileNodeFromArg(arg)?.uri,
    );
    return;
  }
  const client = await studio.auth.client();
  const space = await pickSpace(client, 'Select a space to pull');
  if (space) {
    await pullSpaceToWorkspace(studio, client, space);
  }
}

export async function listSpaces(studio: Studio): Promise<void> {
  const client = await studio.auth.client();
  const space = await pickSpace(client);
  if (!space?.space_id) {
    return;
  }
  const spaceId = space.space_id;
  const title = space.title || spaceId;
  const action = await vscode.window.showQuickPick(
    ['Pull to file', 'Open in browser', 'Ask a question', 'Copy space ID'],
    { title: `${title} (${spaceId})` },
  );
  switch (action) {
    case 'Pull to file':
      await pullSpaceToWorkspace(studio, client, space);
      return;
    case 'Open in browser':
      await vscode.env.openExternal(vscode.Uri.parse(`${client.host}/genie/rooms/${encodeURIComponent(spaceId)}`));
      return;
    case 'Ask a question': {
      const question = await vscode.window.showInputBox({
        title: `Ask "${title}"`,
        prompt: 'Question for Genie',
        placeHolder: 'What were total sales last month?',
        ignoreFocusOut: true,
      });
      if (question?.trim()) {
        await studio.chat.open(
          { spaceId, title, profileName: studio.auth.activeProfile },
          question.trim(),
        );
      }
      return;
    }
    case 'Copy space ID':
      await vscode.env.clipboard.writeText(spaceId);
      void vscode.window.showInformationMessage(`Copied ${spaceId}.`);
      return;
    default:
      return;
  }
}

async function updateSidecarAfterPush(
  uri: vscode.Uri,
  meta: GenieSpaceMeta,
  updated: GenieSpace,
  formatted: string,
): Promise<void> {
  const next: GenieSpaceMeta = {
    ...meta,
    title: updated.title || meta.title,
    warehouseId: updated.warehouse_id ?? meta.warehouseId,
    contentHash: contentHash(formatted),
  };
  if (updated.etag) {
    next.etag = updated.etag;
  } else {
    delete next.etag;
  }
  if (updated.description) {
    next.description = updated.description;
  }
  await writeSpaceMeta(uri, next);
}

/** The space as the workspace stored it after an update, falling back to the one that was sent. */
function storedSpace(updated: GenieSpace, sent: SerializedSpace): SerializedSpace {
  if (updated.serialized_space) {
    try {
      return parseSerializedSpace(updated.serialized_space);
    } catch {
      // Fall through: an unreadable echo must not fail a push that succeeded.
    }
  }
  return sent;
}

async function patchSpace(
  client: GenieClient,
  uri: vscode.Uri,
  meta: GenieSpaceMeta,
  space: SerializedSpace,
  etag: string | undefined,
): Promise<void> {
  const updated = await withProgress(`Pushing "${meta.title}"`, () =>
    client.updateSpace(meta.spaceId, {
      serialized_space: JSON.stringify(canonicalize(space)),
      ...(etag ? { etag } : {}),
    }),
  );
  // Keep local and remote byte-comparable. The workspace re-splits text into lines when it saves a
  // space, so write what it returned (when it returned the space) instead of what was sent.
  const document = await vscode.workspace.openTextDocument(uri);
  const formatted = formatGeniespaceFile(storedSpace(updated, space));
  if (document.getText() !== formatted) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, fullDocumentRange(document), formatted);
    if (await vscode.workspace.applyEdit(edit)) {
      await document.save();
    }
  }
  await updateSidecarAfterPush(uri, meta, updated, formatted);
  void vscode.window.showInformationMessage(`Genie: pushed "${updated.title || meta.title}".`);
}

export type ConflictResolution = 'overwrite' | 'show-diff' | 'cancel';

/** The details handed to `onEtagConflict` and described in the conflict dialog. */
export interface PushConflict {
  /** Etag recorded in the sidecar at the last pull or push. */
  localEtag?: string;
  /** Etag of the space that was just read; unset when only the PATCH revealed the conflict. */
  remoteEtag?: string;
  /** Set when Databricks rejected the PATCH instead of the read-ahead detecting the change. */
  error?: DatabricksApiError;
}

export interface PushOptions {
  /** Tests pass false to skip the confirmation modal; the palette command always confirms. */
  confirm?: boolean;
  /**
   * Called when the push is based on an old version of the space: either the etag read before the
   * PATCH differs from the sidecar, or Databricks rejected the PATCH itself. The tests pass a
   * function so the whole conflict path works without a modal; the command leaves it undefined to
   * get the "Show diff / Overwrite anyway / Cancel" dialog. `overwrite` after a read-ahead conflict
   * PATCHes with the fresh remote etag, after a rejected PATCH it re-sends without an etag.
   */
  onEtagConflict?: (conflict: PushConflict) => Promise<ConflictResolution> | ConflictResolution;
}

async function askConflictResolution(conflict: PushConflict): Promise<ConflictResolution> {
  const choice = await vscode.window.showWarningMessage(
    conflict.error
      ? 'The space changed in the workspace since this file was pulled, so the push was rejected.'
      : 'The space changed in the workspace since this file was pulled.',
    {
      modal: true,
      detail: 'Show the differences, overwrite the remote configuration anyway, or cancel.',
    },
    'Show diff',
    'Overwrite anyway',
    'Cancel',
  );
  if (choice === 'Show diff') {
    return 'show-diff';
  }
  return choice === 'Overwrite anyway' ? 'overwrite' : 'cancel';
}

async function chooseConflictResolution(options: PushOptions, conflict: PushConflict): Promise<ConflictResolution> {
  return options.onEtagConflict ? options.onEtagConflict(conflict) : askConflictResolution(conflict);
}

/** Handles a PATCH that Databricks rejected because the space changed while it was being pushed. */
async function finishRejectedPush(
  studio: Studio,
  client: GenieClient,
  uri: vscode.Uri,
  meta: GenieSpaceMeta,
  space: SerializedSpace,
  options: PushOptions,
  error: DatabricksApiError,
): Promise<boolean> {
  const decision = await chooseConflictResolution(options, { localEtag: meta.etag, error });
  if (decision === 'show-diff') {
    await diffWithRemote(studio, uri);
    return false;
  }
  if (decision !== 'overwrite') {
    return false;
  }
  await patchSpace(client, uri, meta, space, undefined);
  studio.refreshViews();
  return true;
}

/** Pushes one file. Shared by the command and the extension-host test. */
export async function pushSpaceFile(
  studio: Studio,
  uri: vscode.Uri,
  options: PushOptions = {},
): Promise<boolean> {
  const document = await vscode.workspace.openTextDocument(uri);
  const meta = await readSpaceMeta(uri);
  if (!meta) {
    throw new Error(
      `This file has no ${META_FILE_SUFFIX} sidecar. Use "Genie: Create Space from File" or "Genie: Pull Space to File" first.`,
    );
  }
  if (document.isDirty) {
    await document.save();
  }
  const space = parseSerializedSpace(document.getText());
  const diagnostics = validateSpace(space);
  if (vscode.window.activeTextEditor?.document.uri.toString() === uri.toString()) {
    studio.diagnostics.refresh(document);
  }
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  if (errors.length > 0) {
    const first = errors[0];
    throw new Error(
      `Fix ${errors.length} validation error${errors.length === 1 ? '' : 's'} before pushing. First: ${first.path}: ${first.message}`,
    );
  }

  const client = await studio.auth.client(meta.profile || undefined);
  const remote = await withProgress(`Reading "${meta.title}" from Databricks`, () =>
    client.getSpace(meta.spaceId, true),
  );
  const remoteSpace = parseSerializedSpace(requireSerialized(remote, `"${meta.title}"`));
  const diff = diffSpaces(space, remoteSpace);
  if (diffIsEmpty(diff)) {
    void vscode.window.showInformationMessage(`Genie: "${remote.title || meta.title}" is already up to date.`);
    return false;
  }

  // update-space.md does not document the status of a stale etag, so compare the etag that was just
  // read with the sidecar before sending anything. Overwriting then uses the fresh remote etag.
  const plan = planPushEtag(meta.etag, remote.etag);
  if (plan.conflict) {
    const decision = await chooseConflictResolution(options, { localEtag: meta.etag, remoteEtag: remote.etag });
    if (decision === 'show-diff') {
      await diffWithRemote(studio, uri);
      return false;
    }
    if (decision !== 'overwrite') {
      return false;
    }
    try {
      await patchSpace(client, uri, meta, space, plan.etag);
      studio.refreshViews();
      return true;
    } catch (err) {
      if (!etagConflict(err)) {
        throw err;
      }
      return finishRejectedPush(studio, client, uri, meta, space, options, err as DatabricksApiError);
    }
  }

  if (options.confirm !== false) {
    const detail = summarizeDiff(diff)
      .map((line) => `• ${line}`)
      .join('\n');
    const confirmed = await vscode.window.showWarningMessage(
      `Push ${describeDiff(diff)} to "${remote.title || meta.title}"?`,
      { modal: true, detail },
      'Push',
    );
    if (confirmed !== 'Push') {
      return false;
    }
  }

  try {
    await patchSpace(client, uri, meta, space, meta.etag);
    studio.refreshViews();
    return true;
  } catch (err) {
    if (!etagConflict(err)) {
      throw err;
    }
    return finishRejectedPush(studio, client, uri, meta, space, options, err as DatabricksApiError);
  }
}

export async function pushSpace(studio: Studio, arg?: unknown): Promise<void> {
  const document = await requireDocumentForArg(arg);
  await pushSpaceFile(studio, document.uri);
}

export async function createSpaceFromFile(studio: Studio, arg?: unknown): Promise<void> {
  const document = await requireDocumentForArg(arg);
  const existing = await readSpaceMeta(document.uri);
  if (existing) {
    throw new Error(
      `This file is already linked to space ${existing.spaceId}. Use "Genie: Push Space" to update it.`,
    );
  }
  const space = parseSerializedSpace(document.getText());
  const errors = validateSpace(space).filter((diagnostic) => diagnostic.severity === 'error');
  studio.diagnostics.refresh(document);
  if (errors.length > 0) {
    throw new Error(
      `Fix ${errors.length} validation error${errors.length === 1 ? '' : 's'} before creating the space. First: ${errors[0].path}: ${errors[0].message}`,
    );
  }

  const client = await studio.auth.client();
  const warehouse = await pickWarehouse(client);
  if (!warehouse?.id) {
    return;
  }
  const warehouseId = warehouse.id;
  const fallbackTitle =
    path
      .basename(document.uri.fsPath)
      .replace(/\.geniespace\.json$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim() || 'Genie space';
  const title = await vscode.window.showInputBox({
    title: 'Create Genie space',
    prompt: 'Title for the new space',
    value: fallbackTitle,
    ignoreFocusOut: true,
    validateInput: (value) => {
      const trimmed = value.trim();
      if (!trimmed) {
        return 'A title is required.';
      }
      return trimmed.includes('/') ? 'The title cannot contain a slash.' : undefined;
    },
  });
  if (!title) {
    return;
  }
  const parentPath = await vscode.window.showInputBox({
    title: 'Parent workspace folder (optional)',
    prompt: 'Leave empty to use the workspace default folder.',
    placeHolder: '/Workspace/Users/you@example.com',
    ignoreFocusOut: true,
  });
  if (parentPath === undefined) {
    return;
  }

  const created = await withProgress(`Creating "${title.trim()}"`, () =>
    client.createSpace({
      warehouse_id: warehouseId,
      serialized_space: JSON.stringify(canonicalize(space)),
      title: title.trim(),
      ...(parentPath.trim() ? { parent_path: parentPath.trim() } : {}),
    }),
  );
  if (!created.space_id) {
    throw new Error('Databricks created the space but did not return a space_id.');
  }
  const meta: GenieSpaceMeta = {
    spaceId: created.space_id,
    title: created.title || title.trim(),
    warehouseId: created.warehouse_id ?? warehouse.id,
    profile: studio.auth.activeProfile ?? '',
    host: client.host,
    pulledAt: new Date().toISOString(),
    contentHash: contentHash(document.getText()),
  };
  if (created.description) {
    meta.description = created.description;
  }
  if (created.etag) {
    meta.etag = created.etag;
  }
  await writeSpaceMeta(document.uri, meta);
  studio.refreshViews();
  void vscode.window.showInformationMessage(
    `Genie: created "${meta.title}" (${meta.spaceId}) and linked it to this file.`,
  );
}

export async function cloneSpace(studio: Studio, arg?: unknown): Promise<void> {
  const target = await targetFromArg(arg);
  let sourceFull: GenieSpace;
  if (target) {
    const sourceClient = await studio.auth.client(target.profileName);
    sourceFull = await withProgress(`Reading "${target.title}"`, () =>
      sourceClient.getSpace(target.spaceId, true),
    );
  } else {
    const sourceClient = await studio.auth.client();
    const source = await pickSpace(sourceClient, 'Select the space to clone');
    if (!source?.space_id) {
      return;
    }
    sourceFull = await withProgress(`Reading "${source.title || source.space_id}"`, () =>
      sourceClient.getSpace(source.space_id as string, true),
    );
  }
  const serialized = requireSerialized(sourceFull, `"${sourceFull.title || sourceFull.space_id}"`);

  const targetProfile = await pickProfileName(studio, 'Select the target workspace profile');
  if (!targetProfile) {
    return;
  }
  const targetClient = await studio.auth.client(targetProfile);
  const warehouse = await pickWarehouse(targetClient, 'Select the target SQL warehouse');
  if (!warehouse?.id) {
    return;
  }
  const warehouseId = warehouse.id;
  const title = await vscode.window.showInputBox({
    title: `Clone to ${targetClient.host}`,
    prompt: 'Title for the new space',
    value: sourceFull.title || 'Genie space',
    ignoreFocusOut: true,
    validateInput: (value) => {
      const trimmed = value.trim();
      if (!trimmed) {
        return 'A title is required.';
      }
      return trimmed.includes('/') ? 'The title cannot contain a slash.' : undefined;
    },
  });
  if (!title) {
    return;
  }

  const created = await withProgress(`Cloning to ${targetClient.host}`, () =>
    targetClient.createSpace({
      warehouse_id: warehouseId,
      serialized_space: JSON.stringify(canonicalize(parseSerializedSpace(serialized))),
      title: title.trim(),
    }),
  );
  void vscode.window.showInformationMessage(
    `Genie: cloned "${sourceFull.title || sourceFull.space_id}" to ${targetClient.host} as "${
      created.title || title.trim()
    }" (${created.space_id ?? 'unknown id'}).`,
  );
}

export async function diffWithRemote(studio: Studio, arg?: unknown): Promise<void> {
  const document = (await documentForArg(arg)) ?? activeSpaceDocument();
  if (!document) {
    throw new Error('Open a *.geniespace.json file or use the Local Spaces view first.');
  }
  const meta = await readSpaceMeta(document.uri);
  if (!meta) {
    throw new Error('This file has no sidecar, so there is no remote space to diff against.');
  }
  const client = await studio.auth.client(meta.profile || undefined);
  const remote = await withProgress(`Reading "${meta.title || meta.spaceId}"`, () =>
    client.getSpace(meta.spaceId, true),
  );
  const serialized = requireSerialized(remote, `"${meta.title || meta.spaceId}"`);
  const formatted = formatGeniespaceFile(parseSerializedSpace(serialized));
  const remoteUri = vscode.Uri.parse(`genie-remote:/${encodeURIComponent(meta.spaceId)}.geniespace.json`);
  studio.documents.set(remoteUri, formatted);
  await vscode.commands.executeCommand(
    'vscode.diff',
    remoteUri,
    document.uri,
    `${meta.title || meta.spaceId} (remote ↔ local)`,
  );
}

/** Diff a workspace tree space with its linked local file. */
export async function diffWithLocalFile(studio: Studio, arg?: unknown): Promise<void> {
  let target = await targetFromArg(arg);
  let localUri: vscode.Uri | undefined;
  if (target) {
    localUri = await studio.workspacesTree.linkedFile(target.host ?? '', target.spaceId);
    if (!localUri) {
      throw new Error(
        `"${target.title}" has no linked local file. Use "Pull to File" to create one, then edit and diff it.`,
      );
    }
  } else {
    const links = [...(await readLocalLinks()).values()];
    if (links.length === 0) {
      throw new Error('No linked *.geniespace.json file exists. Pull a space to a file first.');
    }
    const picked = await vscode.window.showQuickPick(
      links.map((link) => ({
        label: vscode.workspace.asRelativePath(link.uri),
        description: `${link.meta.title || link.meta.spaceId} · ${link.meta.profile || 'unknown profile'}`,
        link,
      })),
      { title: 'Diff which linked space file?' },
    );
    if (!picked) {
      return;
    }
    localUri = picked.link.uri;
    target = {
      spaceId: picked.link.meta.spaceId,
      title: picked.link.meta.title || picked.link.meta.spaceId,
      profileName: picked.link.meta.profile || undefined,
      host: picked.link.meta.host || undefined,
    };
  }
  if (!localUri || !target) {
    return;
  }
  const client = await studio.auth.client(target.profileName);
  const remote = await withProgress(`Reading "${target.title}"`, () =>
    client.getSpace(target.spaceId, true),
  );
  const serialized = requireSerialized(remote, `"${target.title}"`);
  const formatted = formatGeniespaceFile(parseSerializedSpace(serialized));
  const remoteUri = vscode.Uri.parse(`genie-remote:/${encodeURIComponent(target.spaceId)}.geniespace.json`);
  studio.documents.set(remoteUri, formatted);
  await vscode.commands.executeCommand(
    'vscode.diff',
    remoteUri,
    localUri,
    `${target.title} (remote ↔ local)`,
  );
}

export async function openSpaceInBrowser(studio: Studio, arg?: unknown): Promise<void> {
  const node = spaceNodeFromArg(arg);
  if (node?.host) {
    await vscode.env.openExternal(vscode.Uri.parse(`${node.host}/genie/rooms/${encodeURIComponent(node.spaceId)}`));
    return;
  }
  const client = await studio.auth.client();
  const target = await resolveTargetSpace(client, arg);
  if (!target) {
    return;
  }
  const host = target.host || client.host;
  await vscode.env.openExternal(vscode.Uri.parse(`${host}/genie/rooms/${encodeURIComponent(target.spaceId)}`));
}

export async function copySpaceId(studio: Studio, arg?: unknown): Promise<void> {
  const client = await studio.auth.client();
  const target = await resolveTargetSpace(client, arg);
  if (!target) {
    return;
  }
  await vscode.env.clipboard.writeText(target.spaceId);
  void vscode.window.showInformationMessage(`Copied ${target.spaceId}.`);
}

export async function trashSpace(studio: Studio, arg?: unknown): Promise<void> {
  const client = await studio.auth.client();
  const target = await resolveTargetSpace(client, arg);
  if (!target) {
    return;
  }
  const full = await withProgress(`Reading "${target.title}"`, () => client.getSpace(target.spaceId, false));
  const title = full.title || target.title;
  const confirmed = await vscode.window.showWarningMessage(
    `Move "${title}" to the trash?`,
    { modal: true, detail: 'The space is moved to the Databricks trash. Local files are not deleted.' },
    'Continue',
  );
  if (confirmed !== 'Continue') {
    return;
  }
  const typed = await vscode.window.showInputBox({
    title: 'Confirm',
    prompt: `Type the space title exactly to confirm: ${title}`,
    ignoreFocusOut: true,
    validateInput: (value) => (value === title ? undefined : 'The title does not match.'),
  });
  if (typed === undefined) {
    return;
  }
  await withProgress(`Trashing "${title}"`, () => client.trashSpace(target.spaceId));
  studio.refreshViews();
  void vscode.window.showInformationMessage(`Genie: moved "${title}" to the trash.`);
}
