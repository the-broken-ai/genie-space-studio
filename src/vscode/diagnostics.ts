import * as vscode from 'vscode';
import { locateDiagnosticRange } from '../core/space/jsonPath';
import { SPACE_FILE_SUFFIX } from '../core/space/meta';
import { parseSerializedSpace, SpaceParseError } from '../core/space/serializedSpace';
import { SpaceDiagnostic, validateSpace } from '../core/space/validate';

export const DIAGNOSTIC_SOURCE = 'Genie';

/** Publishes validator diagnostics for every open `*.geniespace.json` document. */
export class DiagnosticsManager implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('genieStudio');
  private readonly info = new Map<vscode.Uri, Map<vscode.Diagnostic, SpaceDiagnostic>>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly output: vscode.LogOutputChannel) {
    this.disposables.push(
      vscode.workspace.onDidOpenTextDocument((document) => this.refresh(document)),
      vscode.workspace.onDidChangeTextDocument((event) => this.refresh(event.document)),
      vscode.workspace.onDidSaveTextDocument((document) => this.refresh(document)),
      vscode.workspace.onDidCloseTextDocument((document) => this.clear(document.uri)),
    );
    for (const document of vscode.workspace.textDocuments) {
      this.refresh(document);
    }
  }

  /** The validator diagnostic behind a VS Code diagnostic, used by the quick fixes. */
  spaceDiagnostic(diagnostic: vscode.Diagnostic): SpaceDiagnostic | undefined {
    for (const map of this.info.values()) {
      const found = map.get(diagnostic);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  refresh(document: vscode.TextDocument): void {
    if (!document.fileName.endsWith(SPACE_FILE_SUFFIX)) {
      return;
    }
    const text = document.getText();
    try {
      const space = validateSpace(parseSerializedSpace(text));
      const diagnostics: vscode.Diagnostic[] = [];
      const info = new Map<vscode.Diagnostic, SpaceDiagnostic>();
      for (const item of space) {
        const diagnostic = this.toDiagnostic(document, text, item);
        diagnostics.push(diagnostic);
        info.set(diagnostic, item);
      }
      this.collection.set(document.uri, diagnostics);
      this.info.set(document.uri, info);
    } catch (err) {
      if (!(err instanceof SpaceParseError)) {
        this.output.error(
          `Could not validate ${document.uri.fsPath}: ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }
      const offset = Math.min(err.offset ?? 0, text.length);
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(document.positionAt(offset), document.positionAt(Math.min(offset + 1, text.length))),
        err.message,
        vscode.DiagnosticSeverity.Error,
      );
      diagnostic.source = DIAGNOSTIC_SOURCE;
      diagnostic.code = 'parse';
      this.collection.set(document.uri, [diagnostic]);
      this.info.set(document.uri, new Map());
    }
  }

  clear(uri: vscode.Uri): void {
    this.collection.delete(uri);
    this.info.delete(uri);
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.collection.dispose();
    this.info.clear();
  }

  private toDiagnostic(document: vscode.TextDocument, text: string, item: SpaceDiagnostic): vscode.Diagnostic {
    const range = locateDiagnosticRange(text, item.path) ?? { start: 0, end: 0 };
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(document.positionAt(range.start), document.positionAt(range.end)),
      item.message,
      item.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
    );
    diagnostic.source = DIAGNOSTIC_SOURCE;
    diagnostic.code = item.code;
    return diagnostic;
  }
}
