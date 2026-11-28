import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { SpaceCodeActionProvider } from './vscode/codeActions';
import { Studio } from './vscode/studio';
import type { LocalSpacesTree } from './vscode/tree/localSpacesTree';
import type { WorkspacesTree } from './vscode/tree/workspacesTree';

/**
 * The API returned by activate(). Only the extension-host tests use it; the extension itself does
 * not depend on a returned value. Exposing the trees lets tests inspect lazy loading without UI
 * clicks or modal dialogs.
 */
export interface GenieStudioApi {
  workspacesTree: WorkspacesTree;
  localSpacesTree: LocalSpacesTree;
  studio: Studio;
}

export function activate(context: vscode.ExtensionContext): GenieStudioApi {
  const studio = new Studio(context);
  const workspacesView = vscode.window.createTreeView('genieStudio.workspaces', {
    treeDataProvider: studio.workspacesTree,
    showCollapseAll: true,
  });
  const localSpacesView = vscode.window.createTreeView('genieStudio.localSpaces', {
    treeDataProvider: studio.localSpacesTree,
  });
  context.subscriptions.push(
    studio,
    workspacesView,
    localSpacesView,
    vscode.workspace.registerTextDocumentContentProvider('genie-remote', studio.documents),
    vscode.workspace.registerTextDocumentContentProvider('genie-answer', studio.documents),
    vscode.languages.registerCodeActionsProvider(
      { language: 'json' },
      new SpaceCodeActionProvider(studio.diagnostics),
      SpaceCodeActionProvider.metadata,
    ),
    ...registerCommands(studio),
  );
  studio.output.info('Genie Space Studio activated.');
  return { workspacesTree: studio.workspacesTree, localSpacesTree: studio.localSpacesTree, studio };
}
