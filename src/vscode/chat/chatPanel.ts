import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { ChatSession, type ChatEvent } from '../../core/chat/chatSession';
import { renderConversationMarkdown } from '../../core/markdown';
import { addExampleSqlToDocument, readSpaceMeta } from '../files';
import { openVirtualDocument } from '../documents';
import { findSpaceFiles } from '../localSpaces';
import type { Studio } from '../studio';
import { parseWebviewMessage, type ExtensionMessage } from './protocol';

export interface ChatTarget {
  spaceId: string;
  title: string;
  profileName?: string;
  /** Workspace URL when known; two profiles for the same host share one panel. */
  host?: string;
  localFile?: vscode.Uri;
}

/**
 * One panel per space + profile. Reveals the existing panel instead of opening a second chat for the
 * same space; the transcript itself is kept by the webview with vscode.setState.
 */
export class ChatPanelManager implements vscode.Disposable {
  private readonly panels = new Map<string, ChatPanel>();
  private lastActive: ChatPanel | undefined;

  constructor(private readonly studio: Studio) {}

  async open(target: ChatTarget, question?: string): Promise<void> {
    const key = `${target.host ?? target.profileName ?? ''}\u0000${target.spaceId}`;
    const existing = this.panels.get(key);
    if (existing) {
      existing.reveal();
      this.lastActive = existing;
      if (question) {
        await existing.ask(question);
      }
      return;
    }
    const created = await ChatPanel.create(this.studio, target, () => {
      const current = this.panels.get(key);
      this.panels.delete(key);
      if (current && this.lastActive === current) {
        this.lastActive = undefined;
      }
    });
    this.panels.set(key, created);
    this.lastActive = created;
    if (question) {
      await created.ask(question);
    }
  }

  /** Exports the last focused chat; used by the command from the palette and the header. */
  async exportActive(): Promise<void> {
    const panel = this.lastActive ?? [...this.panels.values()][0];
    if (!panel) {
      throw new Error('Open a Genie chat first, then export the conversation.');
    }
    await panel.exportTranscript();
  }

  dispose(): void {
    for (const panel of [...this.panels.values()]) {
      panel.dispose();
    }
    this.panels.clear();
    this.lastActive = undefined;
  }
}

class ChatPanel {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly session: ChatSession;
  private readonly host: string;
  private disposed = false;

  private constructor(
    private readonly studio: Studio,
    private readonly target: ChatTarget,
    private readonly panel: vscode.WebviewPanel,
    clientHost: string,
    client: Awaited<ReturnType<Studio['auth']['client']>>,
    private readonly onDisposed: () => void,
  ) {
    this.host = clientHost;
    this.session = new ChatSession({
      client,
      spaceId: target.spaceId,
      timeoutMs: studio.settings.pollTimeoutSeconds * 1000,
      onEvent: (event) => this.emit(event),
    });
    this.panel.webview.html = this.html(this.panel.webview);
    this.panel.iconPath = vscode.Uri.joinPath(studio.context.extensionUri, 'media', 'genie.svg');
    this.panel.onDidDispose(() => this.cleanup(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage((raw: unknown) => void this.handle(raw), null, this.disposables);
  }

  static async create(studio: Studio, target: ChatTarget, onDisposed: () => void): Promise<ChatPanel> {
    const client = await studio.auth.client(target.profileName);
    const media = vscode.Uri.joinPath(studio.context.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel(
      'genieStudio.chat',
      `Genie: ${target.title}`,
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: false,
        localResourceRoots: [media],
      },
    );
    return new ChatPanel(studio, target, panel, client.host, client, onDisposed);
  }

  reveal(): void {
    this.panel.reveal(undefined, false);
  }

  async ask(question: string): Promise<void> {
    this.reveal();
    this.post({ type: 'busy', busy: true });
    try {
      await this.session.ask(question);
    } catch (err) {
      this.post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      this.post({ type: 'busy', busy: false });
    }
  }

  async exportTranscript(): Promise<void> {
    const markdown = renderConversationMarkdown({
      spaceTitle: this.target.title,
      profile: this.target.profileName,
      host: this.host,
      history: this.session.history,
    });
    const name = `conversation-${this.session.currentConversationId ?? 'new'}.md`;
    await openVirtualDocument(this.studio.documents, 'genie-answer', name, markdown);
  }

  dispose(): void {
    this.panel.dispose();
  }

  private cleanup(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.session.cancel();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.onDisposed();
  }

  private post(message: ExtensionMessage): void {
    if (!this.disposed) {
      void this.panel.webview.postMessage(message);
    }
  }

  private emit(event: ChatEvent): void {
    switch (event.type) {
      case 'user':
        this.post({ type: 'user', text: event.text });
        return;
      case 'status':
        this.post({ type: 'status', status: event.status, label: event.label });
        return;
      case 'assistant':
        this.post({ type: 'assistant', turn: event.turn });
        return;
      case 'queryResult':
        this.post({
          type: 'queryResult',
          messageId: event.messageId,
          queryIndex: event.queryIndex,
          result: event.result,
        });
        return;
      case 'error':
        this.post({ type: 'error', message: event.message, errorType: event.errorType });
        return;
      case 'reset':
        this.post({ type: 'reset' });
        return;
    }
  }

  private async handle(raw: unknown): Promise<void> {
    const message = parseWebviewMessage(raw);
    if (!message) {
      this.studio.output.warn('Ignored a malformed message from the chat webview.');
      return;
    }
    switch (message.type) {
      case 'ready':
        this.post({
          type: 'init',
          spaceTitle: this.target.title,
          profile: this.target.profileName ?? this.studio.auth.activeProfile ?? '',
          host: this.host,
          localFile: this.target.localFile ? vscode.workspace.asRelativePath(this.target.localFile) : undefined,
        });
        this.post({ type: 'busy', busy: this.session.busy });
        return;
      case 'ask':
        await this.ask(message.text);
        return;
      case 'cancel':
        this.session.cancel();
        return;
      case 'newConversation':
        this.session.newConversation();
        return;
      case 'feedback':
        try {
          await this.session.sendFeedback(message.messageId, message.rating, message.comment);
        } catch (err) {
          this.post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        }
        return;
      case 'openSql': {
        const document = await vscode.workspace.openTextDocument({ language: 'sql', content: message.sql });
        await vscode.window.showTextDocument(document);
        return;
      }
      case 'copySql':
        await vscode.env.clipboard.writeText(message.sql);
        void vscode.window.showInformationMessage('Genie: SQL copied.');
        return;
      case 'addTrustedSql':
        await this.addTrustedSql(message.question, message.sql);
        return;
      case 'rerunQuery':
        await this.session.rerunQuery(message.queryIndex);
        return;
      case 'export':
        await this.exportTranscript();
        return;
    }
  }

  private async addTrustedSql(question: string, sql: string): Promise<void> {
    let uri = this.target.localFile;
    if (!uri) {
      uri = await this.studio.workspacesTree.linkedFile(this.host, this.target.spaceId);
    }
    if (!uri) {
      const files = await findSpaceFiles();
      if (files.length === 0) {
        throw new Error('No local *.geniespace.json file exists. Pull the space to a file first.');
      }
      const picked = await vscode.window.showQuickPick(
        files.map((file) => ({ label: vscode.workspace.asRelativePath(file), uri: file })),
        { title: 'Add as trusted SQL to which space file?' },
      );
      uri = picked?.uri;
    }
    if (!uri) {
      return;
    }
    const document = await vscode.workspace.openTextDocument(uri);
    await addExampleSqlToDocument(document, question, sql);
    this.studio.diagnostics.refresh(document);
    this.studio.localSpacesTree.refresh();
    this.studio.output.info(`Added trusted SQL to ${vscode.workspace.asRelativePath(uri)}.`);
    void vscode.window.showInformationMessage(
      `Genie: added the question to ${vscode.workspace.asRelativePath(uri)}.`,
    );
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString('hex');
    const media = vscode.Uri.joinPath(this.studio.context.extensionUri, 'media');
    const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'chat.css'));
    const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'chat.js'));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
      `img-src ${webview.cspSource} data:`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="stylesheet" href="${style}" />
    <title>Genie</title>
  </head>
  <body>
    <header>
      <div class="headings">
        <h1 id="space-title">Genie</h1>
        <p id="space-meta"></p>
      </div>
      <div class="header-actions">
        <button id="new-conversation" class="secondary" type="button">New conversation</button>
        <button id="export" class="secondary" type="button">Export</button>
      </div>
    </header>
    <main id="transcript" class="transcript" aria-live="polite"></main>
    <p id="status" class="status" role="status"></p>
    <footer>
      <textarea id="composer" rows="3" placeholder="Ask a question about this space…" aria-label="Question"></textarea>
      <button id="send" type="button">Send</button>
    </footer>
    <script nonce="${nonce}" src="${script}"></script>
  </body>
</html>`;
  }
}

/** Resolves a chat target from a tree node, a local file URI or the active editor's sidecar. */
export async function chatTargetFrom(arg: unknown): Promise<ChatTarget | undefined> {
  if (arg && typeof arg === 'object') {
    const node = arg as {
      kind?: string;
      spaceId?: string;
      title?: string;
      profileName?: string;
      uri?: vscode.Uri;
      meta?: { spaceId?: string; title?: string; profile?: string; host?: string };
    };
    if (node.kind === 'space' && node.spaceId) {
      return {
        spaceId: node.spaceId,
        title: node.title || node.spaceId,
        profileName: node.profileName,
        host: typeof (node as { host?: unknown }).host === 'string' ? (node as { host: string }).host : undefined,
      };
    }
    if (node.kind === 'localFile' && node.uri && node.meta?.spaceId) {
      return {
        spaceId: node.meta.spaceId,
        title: node.meta.title || node.meta.spaceId,
        profileName: node.meta.profile || undefined,
        host: node.meta.host || undefined,
        localFile: node.uri,
      };
    }
    if (node instanceof vscode.Uri) {
      const meta = await readSpaceMeta(node).catch(() => undefined);
      if (meta) {
        return {
          spaceId: meta.spaceId,
          title: meta.title || meta.spaceId,
          profileName: meta.profile || undefined,
          host: meta.host || undefined,
          localFile: node,
        };
      }
    }
  }
  const document = vscode.window.activeTextEditor?.document;
  if (document?.fileName.endsWith('.geniespace.json')) {
    const meta = await readSpaceMeta(document.uri).catch(() => undefined);
    if (meta) {
      return {
        spaceId: meta.spaceId,
        title: meta.title || meta.spaceId,
        profileName: meta.profile || undefined,
        host: meta.host || undefined,
        localFile: document.uri,
      };
    }
  }
  return undefined;
}

