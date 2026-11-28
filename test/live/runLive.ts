import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

/**
 * Optional live test: drives the real extension in VS Code against a REAL Databricks workspace.
 * It is not part of `npm test` because it needs credentials and creates (then trashes) one Genie space.
 *
 *   GENIE_LIVE_PROFILE=<profile in ~/.databrickscfg>  npm run test:live
 *
 * Optional: GENIE_LIVE_WAREHOUSE (warehouse id to use), GENIE_LIVE_SHOTS=<dir> (PNG screenshots of the
 * Xvfb display, needs ffmpeg), GENIE_LIVE_REPORT=<file> (JSON results are written there).
 * No token is ever read, printed or written by this runner: the extension reads the profile itself.
 */
async function main(): Promise<void> {
  if (!process.env.GENIE_LIVE_PROFILE) {
    throw new Error('Set GENIE_LIVE_PROFILE to the name of a profile in ~/.databrickscfg.');
  }
  const extensionDevelopmentPath = path.resolve(__dirname, '../../..');
  const extensionTestsPath = path.resolve(__dirname, './suite/index');
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'genie-studio-live-'));
  const workspaceDir = path.join(tempRoot, 'workspace');
  await fs.mkdir(workspaceDir, { recursive: true });
  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [workspaceDir, '--disable-extensions', '--no-sandbox', '--disable-gpu'],
      extensionTestsEnv: {
        GENIE_STUDIO_TEST: '1',
        GENIE_STUDIO_TEST_WORKSPACE: workspaceDir,
        GENIE_LIVE_PROFILE: process.env.GENIE_LIVE_PROFILE,
        GENIE_LIVE_WAREHOUSE: process.env.GENIE_LIVE_WAREHOUSE ?? '',
        GENIE_LIVE_SHOTS: process.env.GENIE_LIVE_SHOTS ?? '',
        GENIE_LIVE_REPORT: process.env.GENIE_LIVE_REPORT ?? '',
      },
    });
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`Live test run failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
