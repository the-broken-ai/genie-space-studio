import * as path from 'node:path';

export type CliTool = 'databricks' | 'azure';

/**
 * Adjusts a configured CLI executable for the host platform.
 *
 * On Windows `execFile` passes the program name to CreateProcess, which resolves `databricks.exe`
 * but does not apply `PATHEXT` the way a shell does, so the Azure CLI (`az.cmd`) fails with ENOENT.
 * The Databricks CLI is a native `.exe` and must be left alone: appending `.cmd` would break it.
 * `shell: true` is deliberately not used, because the arguments (profile names, tenant ids) are
 * user-controlled.
 */
export function resolveCliPath(configured: string, tool: CliTool, platform: NodeJS.Platform): string {
  if (platform !== 'win32' || tool !== 'azure') {
    return configured;
  }
  if (!configured.trim() || path.win32.extname(configured)) {
    return configured;
  }
  return `${configured}.cmd`;
}
