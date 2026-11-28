import * as vscode from 'vscode';
import { formatGeniespaceFile, newId, parseSerializedSpace } from '../core/space/serializedSpace';
import { DIAGNOSTIC_SOURCE, DiagnosticsManager } from './diagnostics';
import { fullDocumentRange, isSpaceFile } from './files';

/** Quick fixes for the two problems the validator marks as mechanically fixable. */
export class SpaceCodeActionProvider implements vscode.CodeActionProvider {
  static readonly metadata: vscode.CodeActionProviderMetadata = {
    providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
  };

  constructor(private readonly diagnostics: DiagnosticsManager) {}

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    if (!isSpaceFile(document.uri)) {
      return [];
    }
    const relevant = context.diagnostics.filter((diagnostic) => diagnostic.source === DIAGNOSTIC_SOURCE);
    if (relevant.length === 0) {
      return [];
    }
    const actions: vscode.CodeAction[] = [];

    const unsorted = relevant.filter((diagnostic) => this.diagnostics.spaceDiagnostic(diagnostic)?.code === 'unsorted');
    if (unsorted.length > 0) {
      const action = this.sortAction(document, unsorted);
      if (action) {
        actions.push(action);
      }
    }

    for (const diagnostic of relevant) {
      const info = this.diagnostics.spaceDiagnostic(diagnostic);
      if (!info) {
        continue;
      }
      if (info.code === 'invalid-id') {
        const action = new vscode.CodeAction('Generate missing/invalid ID', vscode.CodeActionKind.QuickFix);
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(document.uri, diagnostic.range, `"${newId()}"`);
        action.diagnostics = [diagnostic];
        action.isPreferred = true;
        actions.push(action);
      } else if (info.code === 'missing-id') {
        const action = this.missingIdAction(document, diagnostic);
        if (action) {
          actions.push(action);
        }
      }
    }
    return actions;
  }

  private sortAction(document: vscode.TextDocument, diagnostics: vscode.Diagnostic[]): vscode.CodeAction | undefined {
    let formatted: string;
    try {
      formatted = formatGeniespaceFile(parseSerializedSpace(document.getText()));
    } catch {
      return undefined;
    }
    const action = new vscode.CodeAction('Sort collections (canonical order)', vscode.CodeActionKind.QuickFix);
    action.edit = new vscode.WorkspaceEdit();
    action.edit.replace(document.uri, fullDocumentRange(document), formatted);
    action.diagnostics = diagnostics;
    action.isPreferred = true;
    return action;
  }

  private missingIdAction(document: vscode.TextDocument, diagnostic: vscode.Diagnostic): vscode.CodeAction | undefined {
    const text = document.getText();
    const offset = document.offsetAt(diagnostic.range.start);
    if (text[offset] !== '{') {
      return undefined;
    }
    const opening = document.positionAt(offset + 1);
    const indent = /^\s*/.exec(document.lineAt(opening.line).text)?.[0] ?? '';
    const insert = `\n${indent}  "id": "${newId()}",`;
    const action = new vscode.CodeAction('Generate missing/invalid ID', vscode.CodeActionKind.QuickFix);
    action.edit = new vscode.WorkspaceEdit();
    action.edit.insert(document.uri, opening, insert);
    action.diagnostics = [diagnostic];
    action.isPreferred = true;
    return action;
  }
}
