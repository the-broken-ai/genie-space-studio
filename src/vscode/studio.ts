import * as vscode from 'vscode';
import { redact } from '../core/auth/redact';
import { AuthManager } from './authManager';
import { ChatPanelManager } from './chat/chatPanel';
import { DiagnosticsManager } from './diagnostics';
import { VirtualDocumentStore } from './documents';
import { LocalSpacesTree } from './tree/localSpacesTree';
import { WorkspacesTree } from './tree/workspacesTree';

export interface StudioSettings {
  databricksCliPath: string;
  azureCliPath: string;
  pollTimeoutSeconds: number;
  spacesFolder: string;
  requestTimeoutSeconds: number;
}

function numberSetting(value: number | undefined, fallback: number, minimum: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum ? value : fallback;
}

export function readSettings(): StudioSettings {
  const config = vscode.workspace.getConfiguration('genieStudio');
  return {
    databricksCliPath: config.get<string>('databricksCliPath', 'databricks').trim() || 'databricks',
    azureCliPath: config.get<string>('azureCliPath', 'az').trim() || 'az',
    pollTimeoutSeconds: numberSetting(config.get<number>('pollTimeoutSeconds'), 600, 10),
    spacesFolder: config.get<string>('spacesFolder', 'genie').trim().replace(/^[/\\]+|[/\\]+$/g, '') || 'genie',
    requestTimeoutSeconds: numberSetting(config.get<number>('requestTimeoutSeconds'), 60, 5),
  };
}

/** Everything the commands and views need. Created once in activate() and disposed with the extension. */
export class Studio implements vscode.Disposable {
  readonly output: vscode.LogOutputChannel;
  readonly auth: AuthManager;
  readonly documents: VirtualDocumentStore;
  readonly diagnostics: DiagnosticsManager;
  readonly workspacesTree: WorkspacesTree;
  readonly localSpacesTree: LocalSpacesTree;
  readonly chat: ChatPanelManager;
  private readonly statusBar: vscode.StatusBarItem;
  private disposed = false;

  constructor(readonly context: vscode.ExtensionContext) {
    this.output = vscode.window.createOutputChannel('Genie Space Studio', { log: true });
    this.auth = new AuthManager(context, () => this.settings, this.output);
    this.documents = new VirtualDocumentStore();
    this.diagnostics = new DiagnosticsManager(this.output);
    this.workspacesTree = new WorkspacesTree(this);
    this.localSpacesTree = new LocalSpacesTree(this);
    this.chat = new ChatPanelManager(this);
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.statusBar.command = 'genieStudio.selectProfile';
    this.statusBar.name = 'Genie Space Studio';
    this.auth.onDidChangeProfile(() => void this.profileChanged());
    this.refreshStatusBar();
    void this.profileChanged();
  }

  get settings(): StudioSettings {
    return readSettings();
  }

  /** Re-reads both sidebar trees. Called after profile changes and remote/local writes. */
  refreshViews(): void {
    this.workspacesTree.refresh();
    this.localSpacesTree.refresh();
  }

  /** Always visible: the active profile, or a prompt to choose one. */
  refreshStatusBar(): void {
    const profile = this.auth.activeProfile;
    this.statusBar.text = profile ? `$(sparkle) Genie: ${profile}` : '$(sparkle) Genie: Select profile';
    this.statusBar.tooltip = profile
      ? `Genie Space Studio — ${profile}. Click to select a workspace profile.`
      : 'Genie Space Studio — no workspace profile selected. Click to select one.';
    this.statusBar.show();
  }

  /** Re-resolves the fallback profile, then updates the status bar and both trees. */
  private async profileChanged(): Promise<void> {
    try {
      await this.auth.refreshAutoProfile();
    } catch (err) {
      if (!this.disposed) {
        this.output.warn(
          `Could not read the Databricks profiles: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (this.disposed) {
      return;
    }
    this.refreshStatusBar();
    this.refreshViews();
  }

  /** Shows and logs an error. Cancellation is not an error. */
  reportError(err: unknown): void {
    if (err instanceof Error && err.name === 'AbortError') {
      void vscode.window.showInformationMessage('Genie: cancelled.');
      return;
    }
    const message = redact(err instanceof Error ? err.message : String(err));
    this.output.error(message);
    void vscode.window.showErrorMessage(`Genie: ${message}`);
  }

  dispose(): void {
    this.disposed = true;
    this.chat.dispose();
    this.workspacesTree.dispose();
    this.localSpacesTree.dispose();
    this.documents.dispose();
    this.diagnostics.dispose();
    this.auth.dispose();
    this.statusBar.dispose();
    this.output.dispose();
  }
}
