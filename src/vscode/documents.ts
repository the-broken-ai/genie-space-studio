import * as vscode from 'vscode';

/** Serves generated text for the `genie-remote` and `genie-answer` schemes. */
export type VirtualScheme = 'genie-answer' | 'genie-remote';

/** Opens generated content read-only in the editor and returns its URI. */
export async function openVirtualDocument(
  store: VirtualDocumentStore,
  scheme: VirtualScheme,
  name: string,
  content: string,
  options: { preview?: boolean } = {},
): Promise<vscode.Uri> {
  const uri = vscode.Uri.parse(`${scheme}:/${encodeURIComponent(name)}`);
  store.set(uri, content);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document, { preview: options.preview ?? false });
  return uri;
}

export class VirtualDocumentStore implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly contents = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();

  readonly onDidChange = this.emitter.event;

  set(uri: vscode.Uri, content: string): void {
    this.contents.set(uri.toString(), content);
    this.emitter.fire(uri);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? '';
  }

  dispose(): void {
    this.emitter.dispose();
    this.contents.clear();
  }
}
