import * as vscode from 'vscode';
import { newId, formatGeniespaceFile, parseSerializedSpace } from '../core/space/serializedSpace';
import { validateSpace } from '../core/space/validate';
import { fullDocumentRange, parseDocument } from '../vscode/files';
import type { Studio } from '../vscode/studio';
import { requireDocumentForArg } from './helpers';

export async function validateFile(studio: Studio, arg?: unknown): Promise<void> {
  const document = await requireDocumentForArg(arg);
  studio.diagnostics.refresh(document);

  // A parse error is published by the diagnostics manager at its offset and rethrown here.
  const diagnostics = validateSpace(parseSerializedSpace(document.getText()));
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  const warnings = diagnostics.filter((diagnostic) => diagnostic.severity === 'warning');
  if (errors.length === 0 && warnings.length === 0) {
    void vscode.window.showInformationMessage('Genie: the space file is valid.');
    return;
  }
  const first = errors[0] ?? warnings[0];
  const summary = `${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${
    warnings.length === 1 ? '' : 's'
  }`;
  if (errors.length > 0) {
    void vscode.window.showWarningMessage(`Genie: ${summary}. First: ${first.path}: ${first.message}`);
  } else {
    void vscode.window.showInformationMessage(`Genie: ${summary}.`);
  }
  await vscode.commands.executeCommand('workbench.actions.view.problems');
}

export async function formatFile(studio: Studio, arg?: unknown): Promise<void> {
  const document = await requireDocumentForArg(arg);
  const formatted = formatGeniespaceFile(parseDocument(document));
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, fullDocumentRange(document), formatted);
  if (!(await vscode.workspace.applyEdit(edit))) {
    throw new Error('Could not format the space file.');
  }
  studio.diagnostics.refresh(document);
}

export async function insertId(studio: Studio, _arg?: unknown): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    throw new Error('Open a file and place the cursor where the id should go.');
  }
  const id = newId();
  if (!(await editor.edit((builder) => builder.insert(editor.selection.active, id)))) {
    throw new Error('Could not insert the id.');
  }
  studio.output.info(`Inserted id ${id}.`);
}
