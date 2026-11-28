import type { Studio } from '../vscode/studio';

export async function showLog(studio: Studio): Promise<void> {
  studio.output.show(true);
}
