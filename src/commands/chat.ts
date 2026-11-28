import * as vscode from 'vscode';
import { chatTargetFrom } from '../vscode/chat/chatPanel';
import type { Studio } from '../vscode/studio';
import { pickSpace, resolveTargetSpace } from './helpers';

/** Opens (or reveals) the chat panel for a tree node, a local file or a picked space. */
export async function openChat(studio: Studio, arg?: unknown): Promise<void> {
  const target = await chatTargetFrom(arg);
  if (target) {
    await studio.chat.open(target);
    return;
  }
  const client = await studio.auth.client();
  const space = await pickSpace(client, 'Select a space to chat with');
  if (!space?.space_id) {
    return;
  }
  await studio.chat.open({
    spaceId: space.space_id,
    title: space.title || space.space_id,
    profileName: studio.auth.activeProfile,
  });
}

/** Prompts for a question, then opens the chat panel and sends it. */
export async function askGenie(studio: Studio, arg?: unknown): Promise<void> {
  let target = await chatTargetFrom(arg);
  if (!target) {
    const resolved = await resolveTargetSpace(await studio.auth.client(), arg);
    if (!resolved) {
      return;
    }
    target = resolved;
  }
  const question = await vscode.window.showInputBox({
    title: `Ask "${target.title}"`,
    prompt: 'Question for Genie',
    placeHolder: 'What were total sales last month?',
    ignoreFocusOut: true,
  });
  if (!question?.trim()) {
    return;
  }
  await studio.chat.open(target, question.trim());
}

/** Exports the last focused chat transcript as a Markdown virtual document. */
export async function exportConversation(studio: Studio): Promise<void> {
  await studio.chat.exportActive();
}
