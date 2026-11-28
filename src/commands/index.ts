import * as vscode from 'vscode';
import type { Studio } from '../vscode/studio';
import { runBenchmarks } from './benchmarks';
import { askGenie, exportConversation, openChat } from './chat';
import { formatFile, insertId, validateFile } from './fileCommands';
import { showLog } from './misc';
import { connectWithPat, selectProfile } from './profiles';
import { checkSyncStatus, openTreeItem, refreshWorkspaces } from './sidebar';
import {
  cloneSpace,
  copySpaceId,
  createSpaceFromFile,
  diffWithLocalFile,
  diffWithRemote,
  listSpaces,
  openSpaceInBrowser,
  pullSpace,
  pushSpace,
  trashSpace,
} from './spaces';

type CommandHandler = (studio: Studio, arg?: unknown) => Promise<void>;

/**
 * Registers every command. Tree commands receive the clicked node as their first argument and fall
 * back to QuickPicks, the active editor or the Local Spaces view when invoked from the palette.
 */
export function registerCommands(studio: Studio): vscode.Disposable[] {
  const register = (id: string, run: CommandHandler): vscode.Disposable =>
    vscode.commands.registerCommand(id, async (arg?: unknown) => {
      try {
        await run(studio, arg);
      } catch (err) {
        studio.reportError(err);
      }
    });

  return [
    register('genieStudio.selectProfile', selectProfile),
    register('genieStudio.connectWithPat', connectWithPat),
    register('genieStudio.listSpaces', listSpaces),
    register('genieStudio.refreshWorkspaces', refreshWorkspaces),
    register('genieStudio.pullSpace', pullSpace),
    register('genieStudio.pushSpace', pushSpace),
    register('genieStudio.createSpaceFromFile', createSpaceFromFile),
    register('genieStudio.cloneSpace', cloneSpace),
    register('genieStudio.diffWithRemote', diffWithRemote),
    register('genieStudio.diffWithLocalFile', diffWithLocalFile),
    register('genieStudio.validateFile', validateFile),
    register('genieStudio.formatFile', formatFile),
    register('genieStudio.insertId', insertId),
    register('genieStudio.openChat', openChat),
    register('genieStudio.askGenie', askGenie),
    register('genieStudio.exportConversation', exportConversation),
    register('genieStudio.runBenchmarks', runBenchmarks),
    register('genieStudio.trashSpace', trashSpace),
    register('genieStudio.openSpaceInBrowser', openSpaceInBrowser),
    register('genieStudio.copySpaceId', copySpaceId),
    register('genieStudio.checkSyncStatus', checkSyncStatus),
    register('genieStudio.openTreeItem', openTreeItem),
    register('genieStudio.showLog', showLog),
  ];
}
